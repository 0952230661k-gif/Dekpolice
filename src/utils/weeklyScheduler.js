const config = require("../../config.json");
const db = require("./db");
const time = require("./time");
const embeds = require("./embeds");
const panel = require("./panel");
const weeklyReset = require("./weeklyReset");
const { sendLog } = require("./permissions");
const caseStats = require("./caseStats");
const story = require("./story");
const { EmbedBuilder } = require("discord.js");
const monthlyReport = require("./monthlyReport");

/**
 * ตัดรอบเวรรายสัปดาห์อัตโนมัติ
 *
 * 1) 23:59 น. วันอาทิตย์ (เวลาไทย)
 *    - ปิดเวรของทุกคนที่ยังค้างอยู่ ณ 23:59:00 (คิดชั่วโมงถึง 23:59 หักเวลา วอ.12 ให้เหมือนกดออกเวรเอง)
 *    - สรุป + บันทึกประวัติ + เคลียร์ duty_log + ส่งลงห้อง "สรุปสัปดาห์" (ใช้ weeklyReset.runNow ตัวเดียวกับแอดมินสั่งเอง)
 * 2) 00:00 น. วันจันทร์
 *    - คนที่ถูกตัดตอนอาทิตย์ จะถูกเปิดเวรต่อให้อัตโนมัติ เริ่มนับที่ 00:00:00 ตรงๆ (ยอดตัดเป็นของสัปดาห์เก่า
 *      ส่วนที่เหลือไปเริ่มนับเป็นของสัปดาห์ใหม่ = หักลบกันที่รอยต่อสัปดาห์) ถ้าอยู่สถานะ วอ.12 ก็ยังเป็น วอ.12 ต่อ
 *    - รายชื่อที่ต้องเปิดต่อเก็บไว้ใน bot_state จึงไม่หายถ้าบอทรีสตาร์ทช่วงเที่ยงคืน
 *
 * ความปลอดภัย: บันทึกสัปดาห์ที่ตัดไปแล้วใน bot_state (weekly_autocut_done) กันตัดซ้ำ
 * ถ้าบอทออฟไลน์ตอน 23:59 จนข้ามสัปดาห์ไป จะไม่ตัดย้อนหลังเอง (กันยอดเพี้ยน) แต่แจ้งเตือนในห้องแอดมินให้สั่งเคลียร์เอง
 */

const CUT_HOUR = 23;
const CUT_MINUTE = 59;
const TICK_MS = 10 * 1000;

const KEY_DONE = "weekly_autocut_done"; // weekKey ล่าสุดที่ตัดรอบแล้ว
const KEY_RESUME = "weekly_autocut_resume"; // JSON: { resumeAt, members: [{discordId, name, afk}] }

let running = false;

function weekKeyOf(d) {
  return time.isoWeekKey(d);
}

/** เวลาตัดรอบของสัปดาห์ที่ d อยู่: วันอาทิตย์ 23:59:00 */
function cutTimeOf(d) {
  return d.endOf("isoWeek").startOf("day").hour(CUT_HOUR).minute(CUT_MINUTE).second(0).millisecond(0);
}

/** ปิดเวรที่ค้างอยู่ทั้งหมด ณ เวลา cutAt คืนรายชื่อคนที่ต้องเปิดต่อ */
async function cutOpenSessions(cutAt, note = "ตัดรอบสัปดาห์อัตโนมัติ 23:59 (เปิดเวรต่อ 00:00)") {
  const cutIso = cutAt.toISOString();
  const open = await db.getAllOpenDuty();
  const afkSince = new Map();
  for (const id of await db.getAfkIds()) afkSince.set(id, null);
  // อ่านเวลาเริ่ม วอ.12 แบบละเอียด
  for (const id of afkSince.keys()) afkSince.set(id, await db.getAfkSince(id));

  const carried = [];
  for (const duty of open) {
    // กะที่เริ่มหลังเวลาตัด (กดเข้าเวรระหว่างรอ tick) ปล่อยไว้ ไม่ตัด
    if (time.toTz(duty.checkIn).isAfter(cutAt)) continue;

    const since = afkSince.get(duty.discordId);
    const isAfk = afkSince.has(duty.discordId);
    let pausedMs = duty.pausedMs || 0;
    if (since) pausedMs += Math.max(0, cutAt.valueOf() - new Date(since).getTime());

    const rawHours = time.hoursBetween(duty.checkIn, cutIso);
    const hours = Math.max(0, Math.round((rawHours - pausedMs / 3600000) * 1000000) / 1000000);

    await db.setCheckOut(duty._rowNumber, cutIso, hours, pausedMs, note);
    await db.clearAfk(duty.discordId);
    carried.push({ discordId: duty.discordId, name: duty.name, afk: isAfk, hours, checkIn: duty.checkIn });
  }
  return carried;
}

async function runWeeklyCut(client, cutAt) {
  const weekKey = weekKeyOf(cutAt);
  const resumeAt = cutAt.add(1, "day").startOf("day"); // จันทร์ 00:00:00

  const carried = await cutOpenSessions(cutAt);

  // เก็บรายชื่อเปิดต่อ + กันตัดซ้ำ ก่อนทำขั้นตอนอื่น
  await db.setState(KEY_RESUME, JSON.stringify({ resumeAt: resumeAt.toISOString(), members: carried }));
  await db.setState(KEY_DONE, weekKey);

  try {
    await weeklyReset.runNow(client, { auto: true, carried });
  } catch (err) {
    console.error("[ตัดรอบอัตโนมัติ] สรุป/เคลียร์ไม่สำเร็จ:", err);
    await sendLog(
      client,
      "แอดมิน",
      embeds.errorEmbed(
        `ตัดรอบอัตโนมัติ (${weekKey}) ปิดเวรที่ค้างแล้ว แต่สรุปสัปดาห์/เคลียร์ฐานข้อมูลไม่สำเร็จ — กรุณาสั่ง /เคลียร์ฐานข้อมูลรายสัปดาห์ ด้วยตนเอง`
      )
    );
  }

  // สรุปเคสรายสัปดาห์ → ห้อง logChannels["สรุปเคส"] (ทำแยกจากสรุปเวร พังอันหนึ่งไม่กระทบอีกอัน)
  try {
    const summary = await caseStats.weekSummary(cutAt);
    const pages = embeds.weeklyCaseSummaryEmbeds(summary, time.weekRangeThai(cutAt));
    for (const embed of pages) await sendLog(client, "สรุปเคส", embed);
  } catch (err) {
    console.error("[ตัดรอบอัตโนมัติ] ส่งสรุปเคสรายสัปดาห์ไม่สำเร็จ:", err);
  }

  // เวลาสตอรี่อุ้ม: ส่งสรุปสัปดาห์อย่างเดียว ไม่ตัดจบใคร (สตอรี่จบเมื่อแอดมินกดจบเท่านั้น)
  try {
    await story.weeklyCut(client, cutAt);
  } catch (err) {
    console.error("[ตัดรอบอัตโนมัติ] ตัดเวลาสตอรี่อุ้มไม่สำเร็จ:", err);
  }

  await panel.refreshPanel(client).catch(() => {});
  console.log(`[ตัดรอบอัตโนมัติ] สัปดาห์ ${weekKey} — ตัดเวรค้าง ${carried.length} คน รอเปิดต่อ ${resumeAt.format("DD/MM HH:mm")}`);
}

/** เปิดเวรต่อให้คนที่ถูกตัดตอนอาทิตย์ เมื่อถึง 00:00 วันจันทร์ */
async function resumeIfDue(client) {
  const raw = await db.getState(KEY_RESUME);
  if (!raw) return;

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    await db.setState(KEY_RESUME, "");
    return;
  }
  if (!data || !data.resumeAt) {
    await db.setState(KEY_RESUME, "");
    return;
  }

  const resumeAt = time.toTz(data.resumeAt);
  if (time.now().isBefore(resumeAt)) return;

  // เคลียร์คิวก่อน กันเปิดซ้ำถ้ามี tick ซ้อน/บอทรีสตาร์ท
  await db.setState(KEY_RESUME, "");

  const resumeIso = resumeAt.toISOString();
  let resumed = 0;
  for (const m of data.members || []) {
    const already = await db.findOpenDuty(m.discordId);
    if (already) continue; // กดเข้าเวรเองไปก่อนแล้ว
    const member = await db.findMember(m.discordId);
    if (!member) continue; // ถูกลบออกจากระบบระหว่างนั้น
    await db.addCheckIn({
      discordId: m.discordId,
      name: member.gameName || m.name,
      date: resumeAt.format("YYYY-MM-DD"),
      checkIn: resumeIso,
    });
    if (m.afk) await db.setAfkSince(m.discordId, resumeIso);
    resumed += 1;
  }

  await panel.refreshPanel(client).catch(() => {});
  console.log(`[ตัดรอบอัตโนมัติ] เปิดเวรต่อ 00:00 วันจันทร์ ${resumed} คน`);
}

// ---------- ตัดออกเวรอัตโนมัติรายวัน (config.dailyAutoCutTimes เช่น 06:00 และ 17:00) ----------
// ทุกคนที่ยังเข้าเวรค้างตอนถึงเวลา จะถูกออกเวรให้เหมือนกดออกเวรเอง (คิดชั่วโมงถึงเวลานั้น หักเวลา วอ.12) และไม่เปิดเวรต่อ

const KEY_DAILY = "daily_autocut_last"; // เวลาตัดรอบล่าสุดที่ทำแล้ว (ISO)

function dailyTimes() {
  const raw = Array.isArray(config.dailyAutoCutTimes) ? config.dailyAutoCutTimes : [];
  return raw
    .map((t) => /^(\d{1,2}):(\d{2})$/.exec(String(t).trim()))
    .filter(Boolean)
    .map((m) => ({ h: Number(m[1]), m: Number(m[2]) }))
    .filter((t) => t.h < 24 && t.m < 60);
}

/** เวลาตัดรอบรายวันล่าสุดที่ผ่านมาแล้ว (≤ now) หรือ null ถ้าไม่ได้ตั้งเวลาไว้ */
function latestDailySlot(now) {
  const slots = [];
  for (const dayOffset of [0, -1]) {
    for (const t of dailyTimes()) {
      slots.push(now.add(dayOffset, "day").startOf("day").hour(t.h).minute(t.m).second(0).millisecond(0));
    }
  }
  const passed = slots.filter((s) => !s.isAfter(now)).sort((a, b) => b.valueOf() - a.valueOf());
  return passed[0] || null;
}

async function runDailyCut(client, cutAt) {
  const label = cutAt.format("HH:mm");
  const cut = await cutOpenSessions(cutAt, `ตัดออกเวรอัตโนมัติ ${label}`);
  console.log(`[ตัดออกเวรอัตโนมัติ] ${label} — ออกเวรให้ ${cut.length} คน`);
  if (cut.length === 0) return;

  cut.sort((a, b) => new Date(a.checkIn) - new Date(b.checkIn)); // คนเข้าเวรก่อนอยู่บนสุด
  const lines = [];
  let len = 0;
  for (const c of cut) {
    // ชื่อ (แท็ก) นำหน้า ตามด้วยเวลาที่เข้าเวร (ถ้าไม่ใช่วันเดียวกับเวลาตัด ใส่ "เมื่อวาน"/วันที่กำกับ) และชั่วโมงที่ได้
    const inAt = time.toTz(c.checkIn);
    const dayGap = cutAt.startOf("day").diff(inAt.startOf("day"), "day");
    const dayText = dayGap <= 0 ? "" : dayGap === 1 ? "เมื่อวาน " : `${inAt.format("DD/MM")} `;
    const line = `> <@${c.discordId}> — เข้าเวร ${dayText}${inAt.format("HH:mm")} น. - ออกเวร ${cutAt.format("HH:mm")} น. · รวม ${time.formatDurationThai(c.hours)}`;
    if (len + line.length > 3500) {
      lines.push(`> … และอีก ${cut.length - lines.length} คน`);
      break;
    }
    lines.push(line);
    len += line.length + 1;
  }
  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle(`⏰ ตัดออกเวรอัตโนมัติ ${label} น.`)
    .setDescription(`บอทออกเวรให้ผู้ที่เข้าเวรค้างอยู่ ${cut.length} คน (นับชั่วโมงถึง ${label} น.)\n\n${lines.join("\n")}`)
    .setFooter({ text: "POLICE DUTY SYSTEM • Duty System" })
    .setTimestamp();
  await sendLog(client, "ออกเวร", embed);
  await panel.refreshPanel(client).catch(() => {});
}

async function dailyCutIfDue(client) {
  if (dailyTimes().length === 0) return;
  const slot = latestDailySlot(time.now());
  if (!slot) return;
  const iso = slot.toISOString();
  if ((await db.getState(KEY_DAILY)) === iso) return;
  // บันทึกก่อนตัด กันตัดซ้ำถ้ามี tick ซ้อน/รีสตาร์ท (ถ้าบอทออฟไลน์ตอนนั้น จะตัดย้อนที่เวลาเดิมให้ตอนกลับมา — กะที่เริ่มหลังเวลาตัดไม่ถูกแตะ)
  await db.setState(KEY_DAILY, iso);
  await runDailyCut(client, slot);
}

// ---------- ตัดรอบรายเดือน (ชุดที่ 2 ต่อจากรอบรายสัปดาห์) ----------
// 23:59 น. วันสุดท้ายของเดือน: ปิดเวรที่ค้างอยู่ทุกคน ณ 23:59:00 (นับเป็นของเดือนเก่า) แล้วเปิดต่อให้ 00:00 วันที่ 1 (นับเป็นของเดือนใหม่)
// จากนั้น 00:00 วันที่ 1 บอทส่งสรุปเดือนเข้าห้อง "สรุปเดือน" (monthlyIfDue ด้านล่าง) — ยอดครบเพราะไม่มีกะค้างข้ามเดือน
// ถ้าวันสุดท้ายของเดือนตรงกับวันอาทิตย์ จะตัดพร้อมรอบสัปดาห์ (รวมรายชื่อเปิดต่อเข้าด้วยกัน ไม่ซ้ำคน)
const KEY_MCUT = "monthly_autocut_done"; // เดือนล่าสุดที่ตัดรอบแล้ว เช่น "2026-12"

function monthlyCutTimeOf(d) {
  return d.endOf("month").startOf("day").hour(CUT_HOUR).minute(CUT_MINUTE).second(0).millisecond(0);
}

async function runMonthlyCut(client, cutAt) {
  const monthKey = cutAt.format("YYYY-MM");
  const resumeAt = cutAt.add(1, "day").startOf("day"); // วันที่ 1 00:00:00
  const carried = await cutOpenSessions(cutAt, "ตัดรอบเดือนอัตโนมัติ 23:59 (เปิดเวรต่อ 00:00)");

  // รวมกับรายชื่อเปิดต่อของรอบสัปดาห์ (ถ้าตัดพร้อมกัน) เพื่อไม่ให้ทับกัน
  let members = carried;
  const raw = await db.getState(KEY_RESUME);
  if (raw) {
    try {
      const old = JSON.parse(raw);
      if (old && old.resumeAt && time.toTz(old.resumeAt).valueOf() === resumeAt.valueOf()) {
        const ids = new Set(carried.map((c) => c.discordId));
        members = [...carried, ...(old.members || []).filter((m) => !ids.has(m.discordId))];
      }
    } catch {
      /* ข้อมูลเก่าเสีย → ใช้รายชื่อใหม่ */
    }
  }
  await db.setState(KEY_RESUME, JSON.stringify({ resumeAt: resumeAt.toISOString(), members }));
  await db.setState(KEY_MCUT, monthKey);

  await panel.refreshPanel(client).catch(() => {});
  console.log(`[ตัดรอบเดือน] ${monthKey} — ตัดเวรค้าง ${carried.length} คน รอเปิดต่อ ${resumeAt.format("DD/MM HH:mm")}`);
}

// ---------- สรุปชั่วโมงรายเดือนอัตโนมัติ: วันที่ 1 ของเดือนใหม่ เวลา 00:00 น. ----------
const KEY_MONTHLY = "monthly_report_last"; // เดือนล่าสุดที่ส่งสรุปแล้ว เช่น "2026-12"
const MONTHLY_HOUR = 0;
const MONTHLY_MINUTE = 0;

async function monthlyIfDue(client) {
  const n = time.now();
  const dueAt = n.startOf("month").hour(MONTHLY_HOUR).minute(MONTHLY_MINUTE);
  if (n.isBefore(dueAt)) return;
  const prev = n.startOf("month").subtract(1, "month");
  const prevKey = prev.format("YYYY-MM");
  if ((await db.getState(KEY_MONTHLY)) === prevKey) return;
  await db.setState(KEY_MONTHLY, prevKey); // บันทึกก่อนส่ง กันส่งซ้ำถ้ามี tick ซ้อน/รีสตาร์ท
  const ok = await monthlyReport.post(client, prev.year(), prev.month() + 1, { auto: true });
  console.log(`[สรุปเดือน] ส่งสรุปเดือน ${prevKey} ${ok ? "สำเร็จ" : "ไม่สำเร็จ (ยังไม่ได้ตั้งห้อง หรือส่งไม่ได้) — ใช้ /สรุปเดือน เดือน:" + prevKey + " ส่งเองได้"}`);
  if (!ok) {
    // ส่งเข้าห้องสรุปเดือนไม่ได้ (ห้องผิด/บอทไม่มีสิทธิ์) → เตือนในห้องแอดมิน จะได้ไม่พลาดเงียบๆ
    await sendLog(
      client,
      "แอดมิน",
      embeds.errorEmbed(`⚠️ บอทส่งสรุปเดือน ${prevKey} เข้าห้องสรุปเดือนไม่สำเร็จ — ตรวจ logChannels["สรุปเดือน"] และสิทธิ์บอท แล้วสั่ง /สรุปเดือน เดือน:${prevKey} ด้วยตนเอง`)
    ).catch(() => {});
  }
}

async function tick(client) {
  if (running) return;
  running = true;
  try {
    const now = time.now();
    const currentWeek = weekKeyOf(now);
    const lastDone = await db.getState(KEY_DONE);

    // ถึงเวลาตัดรอบ: วันอาทิตย์ 23:59 เป็นต้นไป และยังไม่เคยตัดสัปดาห์นี้
    const cutAt = cutTimeOf(now);
    if (lastDone !== currentWeek && !now.isBefore(cutAt)) {
      await runWeeklyCut(client, cutAt);
    } else if (lastDone && lastDone !== currentWeek && lastDone !== weekKeyOf(now.subtract(1, "week"))) {
      // พลาดการตัดรอบของสัปดาห์ที่แล้ว (บอทออฟไลน์ตอน 23:59) — ไม่ตัดย้อนหลังเอง แจ้งแอดมินแทน
      await db.setState(KEY_DONE, weekKeyOf(now.subtract(1, "week")));
      await sendLog(
        client,
        "แอดมิน",
        embeds.errorEmbed(
          "⚠️ บอทไม่ได้ตัดรอบสัปดาห์ที่ผ่านมาอัตโนมัติ (บอทออฟไลน์ตอน 23:59 น. วันอาทิตย์) — กรุณาตรวจเวรค้างและสั่ง /เคลียร์ฐานข้อมูลรายสัปดาห์ ด้วยตนเอง"
        )
      );
    }

    // ตัดรอบรายเดือน: วันสุดท้ายของเดือน 23:59 เป็นต้นไป และยังไม่เคยตัดเดือนนี้ (ทำหลังรอบสัปดาห์เสมอ)
    const currentMonth = now.format("YYYY-MM");
    const lastMonthCut = await db.getState(KEY_MCUT);
    const monthCutAt = monthlyCutTimeOf(now);
    if (lastMonthCut !== currentMonth && !now.isBefore(monthCutAt)) {
      await runMonthlyCut(client, monthCutAt);
    } else if (lastMonthCut && lastMonthCut !== currentMonth && lastMonthCut !== now.startOf("month").subtract(1, "month").format("YYYY-MM")) {
      // พลาดการตัดรอบของเดือนที่แล้ว (บอทออฟไลน์ตอน 23:59 วันสุดท้ายของเดือน) — ไม่ตัดย้อนหลังเอง แจ้งแอดมินแทน
      await db.setState(KEY_MCUT, now.startOf("month").subtract(1, "month").format("YYYY-MM"));
      await sendLog(
        client,
        "แอดมิน",
        embeds.errorEmbed("⚠️ บอทไม่ได้ตัดรอบเดือนที่ผ่านมาอัตโนมัติ (บอทออฟไลน์ตอน 23:59 น. วันสุดท้ายของเดือน) — ตรวจเวรที่ค้างข้ามเดือน แล้วใช้ /สรุปเดือน ตรวจยอดอีกครั้ง")
      );
    }

    await resumeIfDue(client);
    await dailyCutIfDue(client);
    await monthlyIfDue(client);
  } catch (err) {
    console.error("[ตัดรอบอัตโนมัติ] เกิดข้อผิดพลาด:", err);
  } finally {
    running = false;
  }
}

async function start(client) {
  // ครั้งแรกที่ deploy: ถือว่าสัปดาห์ก่อนหน้าตัดไปแล้ว (กันแจ้งเตือนพลาดรอบเท็จ)
  if (!(await db.getState(KEY_DONE))) {
    await db.setState(KEY_DONE, weekKeyOf(time.now().subtract(1, "week")));
  }
  // ครั้งแรกที่ deploy: ถือว่ารอบตัดรายวันล่าสุดผ่านไปแล้ว (ไม่ตัดย้อนหลังตอนเพิ่งอัปเดตบอท)
  if (!(await db.getState(KEY_DAILY)) && dailyTimes().length > 0) {
    const slot = latestDailySlot(time.now());
    if (slot) await db.setState(KEY_DAILY, slot.toISOString());
  }
  // ครั้งแรกที่ deploy: ถือว่าสรุปเดือนก่อนหน้าส่งไปแล้ว (ไม่ส่งย้อนหลังตอนเพิ่งอัปเดตบอท — ข้อมูลรายวันเริ่มเก็บตั้งแต่เวอร์ชันนี้)
  if (!(await db.getState(KEY_MONTHLY))) {
    await db.setState(KEY_MONTHLY, time.now().startOf("month").subtract(1, "month").format("YYYY-MM"));
  }
  // ครั้งแรกที่ deploy: ถือว่ารอบตัดเดือนก่อนหน้าผ่านไปแล้ว
  if (!(await db.getState(KEY_MCUT))) {
    await db.setState(KEY_MCUT, time.now().startOf("month").subtract(1, "month").format("YYYY-MM"));
  }
  await tick(client);
  setInterval(() => tick(client), TICK_MS);
  console.log("[ตัดรอบอัตโนมัติ] เปิดใช้งาน: ตัดเวร 23:59 น. วันอาทิตย์ / เปิดเวรต่อ 00:00 น. วันจันทร์");
  console.log("[ตัดรอบเดือน] เปิดใช้งาน: ตัดเวร 23:59 น. วันสุดท้ายของเดือน / เปิดต่อ + ส่งสรุปเดือน 00:00 น. วันที่ 1");
  console.log(`[ตัดออกเวรอัตโนมัติ] รายวัน: ${dailyTimes().map((t) => String(t.h).padStart(2, "0") + ":" + String(t.m).padStart(2, "0")).join(", ") || "ปิด"}`);
}

module.exports = { latestDailySlot, runDailyCut, start, tick, runWeeklyCut, runMonthlyCut, resumeIfDue, cutTimeOf, monthlyCutTimeOf };
