const { EmbedBuilder, MessageFlags } = require("discord.js");
const config = require("../../config.json");
const db = require("./db");
const time = require("./time");

/**
 * สรุปชั่วโมงเวรรายเดือน แยกตามสัปดาห์ของเดือน (ตามวันที่ ไม่ใช่จันทร์–อาทิตย์)
 *   สัปดาห์ 1 = วันที่ 1–7, 2 = 8–14, 3 = 15–21, 4 = 22–28, 5 = 29–สิ้นเดือน
 * ข้อมูลมาจาก duty_archive (รอบที่ถูกเคลียร์รายสัปดาห์ไปแล้ว) + duty_log (รอบที่ยังไม่ถูกเคลียร์)
 * ชั่วโมงของแต่ละรอบนับเป็นของ "วันที่เข้าเวร" (เหมือนที่ /ชั่วโมง คำนวณ) รอบที่ยังเข้าเวรค้างอยู่ไม่นับ
 * Steam Hex ดึงจากใบสมัครล่าสุดของแต่ละคน (ถ้าไม่มีแสดง "ไม่พบ")
 * แสดงเป็นชั่วโมงเต็ม (ปัดใกล้สุด) ไม่มีนาที/วินาที และคิด point = ชั่วโมง × pointsPerHour (config.json, ค่าเริ่มต้น 20)
 *   ยอดรวมทั้งเดือนคำนวณจากเวลาจริงแล้วค่อยปัด จึงอาจต่างจากผลบวกของแต่ละสัปดาห์ที่ปัดแล้ว 1–2 ชั่วโมง
 */

const WEEKS = 5;
const THAI_MONTHS = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
];

const weekOfDay = (day) => Math.min(WEEKS, Math.floor((day - 1) / 7) + 1);
const round = (n) => Math.round(n * 1000000) / 1000000;

function weekRanges(daysInRange) {
  const out = [];
  for (let w = 1; w <= WEEKS; w++) {
    const from = (w - 1) * 7 + 1;
    const to = w === WEEKS ? daysInRange : Math.min(w * 7, daysInRange);
    out.push({ week: w, from, to, empty: from > daysInRange });
  }
  return out;
}

/** "2026-12" → { year, month } (ว่าง = เดือนปัจจุบัน) คืน null ถ้ารูปแบบผิด */
function parseMonthKey(text) {
  if (!text) {
    const n = time.now();
    return { year: n.year(), month: n.month() + 1 };
  }
  const m = /^(\d{4})-(\d{1,2})$/.exec(String(text).trim());
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return { year: Number(m[1]), month };
}

const POINTS_PER_HOUR = Number(config.pointsPerHour) > 0 ? Number(config.pointsPerHour) : 20;
const wholeHours = (h) => Math.floor((h || 0) + 0.5); // ปัดใกล้สุด
const fmtNum = (n) => n.toLocaleString("en-US");

/** รวบรวมข้อมูลของเดือน คืน { rows, totals, ... } rows เรียงจากชั่วโมงมากไปน้อย */
async function build(year, month) {
  const first = time.toTz(`${year}-${String(month).padStart(2, "0")}-01`).startOf("month");
  const monthDays = first.daysInMonth();
  const nowT = time.now();
  const isCurrent = nowT.isSame(first, "month");
  const lastDay = isCurrent ? nowT.date() : monthDays; // เดือนปัจจุบัน = นับถึงวันนี้
  const startDate = first.format("YYYY-MM-DD");
  const endDate = first.date(monthDays).format("YYYY-MM-DD");

  const perUser = new Map(); // id -> { name, weeks:[5], sessions }
  const add = (id, name, refDate, hours, counted) => {
    const day = Number(refDate.slice(8, 10));
    if (!perUser.has(id)) perUser.set(id, { name, weeks: Array(WEEKS).fill(0), sessions: 0 });
    const u = perUser.get(id);
    if (name) u.name = name;
    u.weeks[weekOfDay(day) - 1] += hours;
    if (counted) u.sessions += 1;
  };

  for (const r of await db.getArchivedDutyBetween(startDate, endDate)) {
    add(r.discordId, r.name, r.refDate, r.hours, r.status === "ออกเวร");
  }
  for (const log of await db.getDutyLogs()) {
    if (!db.isCountedStatus(log.status)) continue;
    const refDate = db.dutyRefDate(log);
    if (!refDate || refDate < startDate || refDate > endDate) continue;
    add(log.discordId, log.name, refDate, parseFloat(log.hours) || 0, log.status === "ออกเวร");
  }

  const members = await db.getAllMembers();
  const memberMap = new Map(members.map((m) => [m.discordId, m]));
  const steam = await db.getSteamHexMap();
  for (const m of members) {
    if (!perUser.has(m.discordId)) perUser.set(m.discordId, { name: m.gameName, weeks: Array(WEEKS).fill(0), sessions: 0 });
  }

  const rows = [...perUser.entries()].map(([id, u]) => {
    const m = memberMap.get(id);
    const weeks = u.weeks.map(round);
    return {
      discordId: id,
      name: m?.gameName || u.name || id,
      position: m?.position || "",
      badge: m?.badgeNumber || "",
      inRoster: !!m,
      steamHex: m?.steamHex || steam.get(id) || "ไม่พบ",
      weeks,
      total: round(weeks.reduce((a, b) => a + b, 0)),
      sessions: u.sessions,
    };
  });
  rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "th"));

  const weekTotals = Array.from({ length: WEEKS }, (_, i) => round(rows.reduce((s, r) => s + r.weeks[i], 0)));
  return {
    year,
    month,
    monthDays,
    lastDay,
    isCurrent,
    rangeText: `1–${lastDay} ${THAI_MONTHS[month - 1]} ${year}`,
    ranges: weekRanges(lastDay),
    rows,
    weekTotals,
    total: round(weekTotals.reduce((a, b) => a + b, 0)),
    active: rows.filter((r) => r.total > 0).length,
  };
}

function personBlock(rank, r, ranges) {
  const label = `${r.position ? `[${r.position}] ` : ""}${r.name}`;
  const weeks = ranges
    .filter((x) => !x.empty)
    .map((x) => `ส.${x.from}-${x.to} **${wholeHours(r.weeks[x.week - 1])}**`)
    .join(" · ");
  const hours = wholeHours(r.total);
  return (
    `**${rank}. ${label}** <@${r.discordId}>\n` +
    `🆔 \`${r.discordId}\`\n` +
    `🎮 ${r.steamHex === "ไม่พบ" ? "ไม่พบ" : `\`${r.steamHex}\``}\n` +
    `${weeks} (ชั่วโมง)\n` +
    `⏱️ **รวม ${fmtNum(hours)} ชั่วโมง**\n` +
    `⭐ **รวม ${fmtNum(hours * POINTS_PER_HOUR)} point**`
  );
}

/**
 * แปลงข้อมูลเป็นข้อความ Discord พร้อมส่ง: [{ embeds: [...] }, ...]
 * แบ่งอัตโนมัติตามลิมิต (description ≤ 4096 / ข้อความละ ≤ 10 embed และรวมไม่เกิน 6000 ตัวอักษร)
 */
function buildMessages(data, { auto = false } = {}) {
  const active = data.rows.filter((r) => r.total > 0);
  const idle = data.rows.filter((r) => r.total <= 0);
  const totalHours = wholeHours(data.total);

  const header = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`📅 สรุปชั่วโมงเวรประจำเดือน · ${data.rangeText}`)
    .setDescription(
      `${auto ? "ส่งอัตโนมัติต้นเดือน\n" : ""}อัตรา 1 ชั่วโมง = ${POINTS_PER_HOUR} point\n` +
        `> 👥 มีชั่วโมง **${data.active}** คน · ⏱️ รวม **${fmtNum(totalHours)}** ชั่วโมง · ⭐ **${fmtNum(totalHours * POINTS_PER_HOUR)}** point\n\n` +
        data.ranges
          .filter((x) => !x.empty)
          .map((x) => `ส.${x.from}-${x.to}: **${fmtNum(wholeHours(data.weekTotals[x.week - 1]))}** ชั่วโมง`)
          .join("\n")
    )
    .setFooter({ text: "POLICE DUTY SYSTEM • Monthly Summary" })
    .setTimestamp();

  // รายคน: แบ่งเป็นก้อน embed ละไม่เกิน ~3800 ตัวอักษร
  const chunks = [];
  let cur = [];
  let len = 0;
  active.forEach((r, i) => {
    const block = personBlock(i + 1, r, data.ranges);
    if (cur.length > 0 && len + block.length + 2 > 3800) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(block);
    len += block.length + 2;
  });
  if (idle.length > 0) {
    const line = `**ไม่มีชั่วโมงในเดือนนี้ (${idle.length} คน):** ${idle.map((r) => r.name).join(", ")}`.slice(0, 1500);
    if (cur.length > 0 && len + line.length + 2 > 3800) {
      chunks.push(cur);
      cur = [];
    }
    cur.push(line);
  }
  if (cur.length > 0) chunks.push(cur);

  const total = chunks.length;
  const people = chunks.map((blocks, i) =>
    new EmbedBuilder()
      .setColor(0x5865f2)
      .setDescription(blocks.join("\n\n"))
      .setFooter({ text: `หน้า ${i + 1}/${total}` })
  );

  // จัดกลุ่ม embed เป็นข้อความ: ไม่เกิน 10 embed และรวมไม่เกิน 5500 ตัวอักษรต่อข้อความ
  const size = (e) => (e.data.title?.length || 0) + (e.data.description?.length || 0) + (e.data.footer?.text?.length || 0);
  const messages = [];
  let msg = [header];
  let msgLen = size(header);
  for (const e of people) {
    if (msg.length >= 10 || msgLen + size(e) > 5500) {
      messages.push({ embeds: msg });
      msg = [];
      msgLen = 0;
    }
    msg.push(e);
    msgLen += size(e);
  }
  messages.push({ embeds: msg });
  return messages;
}

/** ห้องที่ส่งสรุปเดือน: logChannels["สรุปเดือน"] ถ้าไม่ตั้งใช้ห้อง "สรุปสัปดาห์" แทน */
function targetChannelId() {
  const ok = (id) => id && !String(id).startsWith("ใส่_") && id !== "-";
  const c = config.logChannels || {};
  return ok(c["สรุปเดือน"]) ? c["สรุปเดือน"] : ok(c["สรุปสัปดาห์"]) ? c["สรุปสัปดาห์"] : null;
}

/** ส่งสรุปเดือนเข้าห้อง คืน true ถ้าส่งสำเร็จ */
async function post(client, year, month, opts = {}) {
  const id = targetChannelId();
  if (!id) return false;
  try {
    const channel = await client.channels.fetch(id);
    if (!channel) return false;
    const messages = buildMessages(await build(year, month), opts);
    for (const m of messages) await channel.send({ ...m, allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    console.error("[สรุปเดือน] ส่งไม่สำเร็จ:", err.message);
    return false;
  }
}

/** ใช้ร่วมกันทั้งคำสั่ง /สรุปเดือน และปุ่มในแผงแอดมิน (ต้อง deferReply แบบ ephemeral มาก่อน) */
async function replyToAdmin(interaction, monthText) {
  const embeds = require("./embeds");
  const ym = parseMonthKey(monthText);
  if (!ym) {
    return interaction.editReply({ embeds: [embeds.errorEmbed("รูปแบบเดือนไม่ถูกต้อง ใช้ ปปปป-ดด เช่น 2026-12")] });
  }
  const posted = await post(interaction.client, ym.year, ym.month);
  if (posted) {
    return interaction.editReply({
      embeds: [embeds.successEmbed(`ส่งสรุปเดือนไปที่ห้อง <#${targetChannelId()}> เรียบร้อยแล้ว`)],
    });
  }
  // ไม่ได้ตั้งห้อง/ส่งไม่สำเร็จ → แสดงให้แอดมินเห็นคนเดียวแทน
  const messages = buildMessages(await build(ym.year, ym.month));
  await interaction.editReply({ embeds: [embeds.errorEmbed('ยังไม่ได้ตั้งห้อง logChannels["สรุปเดือน"] หรือส่งเข้าห้องไม่สำเร็จ — แสดงสรุปให้เห็นคนเดียวแทน'), ...messages[0].embeds].slice(0, 10) });
  for (const m of messages.slice(1)) await interaction.followUp({ ...m, flags: MessageFlags.Ephemeral });
}

module.exports = { build, buildMessages, post, replyToAdmin, parseMonthKey, weekOfDay, targetChannelId, THAI_MONTHS };
