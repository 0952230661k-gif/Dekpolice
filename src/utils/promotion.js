const { EmbedBuilder } = require("discord.js");
const dayjs = require("dayjs");
const db = require("./db");
const time = require("./time");
const config = require("../../config.json");

/**
 * ระบบประกาศรายชื่อผู้มีสิทธิ์สอบเลื่อนยศ
 * เงื่อนไขอยู่ใน config.json → "promotions" (แก้ตัวเลขได้ที่นั่นโดยไม่ต้องแก้โค้ด)
 *
 * วิธีนับ
 *  - เคสงานดำ = เคสทั่วไปที่ "ส่งเอง" (owner) และยังไม่ถูกยกเลิก — ไม่นับเคสที่ถูกแท็กร่วม และไม่นับเคสอุ้มห่อ
 *  - ชั่วโมงเวร = ออกเวร + ปรับเพิ่ม/ปรับลด จาก duty_log + duty_archive (รอบที่เคลียร์รายสัปดาห์ไปแล้ว)
 *  - จำนวนวันที่เข้าเวร = จำนวนวัน (ปฏิทินไทย) ที่มีรอบ "ออกเวร" อย่างน้อย 1 รอบ
 *  - สเตจที่ hoursSincePromotion=true นับชั่วโมงเฉพาะตั้งแต่วันที่ได้ตำแหน่งปัจจุบัน (members.position_since)
 */

const STATE_PANEL = "promo_panel"; // { channelId, messageId }
const STATE_ELIGIBLE = "promo_eligible"; // { [stageId]: [discordId, ...] } ที่เคยประกาศแล้ว

const round2 = (n) => Math.round((n || 0) * 100) / 100;

function stages() {
  return Array.isArray(config.promotions) ? config.promotions : [];
}

function fmtHours(h) {
  const totalMin = Math.floor((h || 0) * 60 + 1e-6);
  return `${Math.floor(totalMin / 60)} ชม. ${totalMin % 60} นาที`;
}

/**
 * ผลสอบจากเว็บข้อสอบ (ตาราง attempts ในฐานข้อมูลเดียวกัน) ผูกกับสเตจผ่าน config.promotions[].examLinks
 *   { "label": "สอบกฎชีส", "examId": 3 }                 ← จับคู่ด้วยเลขข้อสอบ (แม่นที่สุด)
 *   { "label": "สอบกฎชีส", "titleContains": "กฎชีส" }      ← จับคู่ด้วยคำในชื่อข้อสอบ
 * นับเฉพาะรอบที่ "ผ่าน" และสอบหลังวันที่ได้ตำแหน่งปัจจุบัน (กันผลสอบของสเตจก่อนหน้ามานับซ้ำ)
 * ไม่มีผลต่อ "มีสิทธิ์สอบ" (eligible) — ใช้แสดงว่าสอบผ่านครบหรือยัง
 */
function linkMatches(link, attempt) {
  const hasId = link.examId !== undefined && link.examId !== null && link.examId !== "";
  const hasTitle = !!link.titleContains;
  if (!hasId && !hasTitle) return false;
  if (hasId && Number(link.examId) !== Number(attempt.examId)) return false;
  if (hasTitle && !String(attempt.examTitle || "").includes(link.titleContains)) return false;
  return true;
}

/** สเตจ + ลิงก์สอบที่รอบสอบนี้เข้าเงื่อนไข (ใช้ตอนแจ้งผลสอบใน Discord) */
function linksForAttempt(member, attempt) {
  const out = [];
  if (!member) return out;
  for (const stage of stages()) {
    if (stage.fromPosition !== member.position) continue;
    for (const link of stage.examLinks || []) {
      if (linkMatches(link, attempt)) out.push({ stage, link });
    }
  }
  return out;
}

const fmtScore = (n) => (n == null ? "-" : String(Math.round(n * 100) / 100));

/** รวบรวมข้อมูลดิบครั้งเดียว แล้วคำนวณให้สมาชิกทุกคน */
async function loadData() {
  const [members, cases, logs, archived, passedExams] = await Promise.all([
    db.getAllMembers(),
    db.getAllCases(),
    db.getDutyLogs(),
    db.getAllArchivedDuty(),
    db.getPassedExamAttempts().catch((err) => {
      console.error("[สอบเลื่อนยศ] อ่านผลสอบจากเว็บไม่สำเร็จ:", err.message);
      return [];
    }),
  ]);

  const examBy = new Map();
  for (const a of passedExams) {
    if (!examBy.has(a.discordId)) examBy.set(a.discordId, []);
    examBy.get(a.discordId).push(a);
  }

  // ชั่วโมงเวรของแต่ละคน: [{ refDate, hours, isDuty }]
  const dutyBy = new Map();
  const push = (id, rec) => {
    if (!dutyBy.has(id)) dutyBy.set(id, []);
    dutyBy.get(id).push(rec);
  };
  for (const row of logs) {
    if (!db.isCountedStatus(row.status)) continue;
    const refDate = db.dutyRefDate(row);
    if (!refDate) continue;
    push(row.discordId, { refDate, hours: parseFloat(row.hours) || 0, isDuty: row.status === "ออกเวร" });
  }
  for (const row of archived) {
    push(row.discordId, { refDate: row.refDate, hours: row.hours, isDuty: row.status === "ออกเวร" });
  }

  // เคสทั่วไปที่ส่งเอง (ไม่รวมแท็ก, ไม่รวมที่ยกเลิก, ไม่รวมเคสอุ้มห่อ)
  const caseCount = new Map();
  for (const c of cases) {
    if (c.status !== "active" || c.caseType === "อุ้มห่อ") continue;
    caseCount.set(c.ownerId, (caseCount.get(c.ownerId) || 0) + 1);
  }

  return { members, dutyBy, caseCount, examBy };
}

/** คำนวณความคืบหน้าของสมาชิกคนหนึ่งตามเงื่อนไขของสเตจหนึ่ง */
function evaluateMember(member, stage, data) {
  const records = data.dutyBy.get(member.discordId) || [];
  const since = member.positionSince || member.registeredAt || null;
  const sinceDate = since ? time.toTz(since).format("YYYY-MM-DD") : null;

  const scoped = stage.hoursSincePromotion && sinceDate ? records.filter((r) => r.refDate >= sinceDate) : records;
  const hours = scoped.reduce((a, r) => a + r.hours, 0);
  const dutyDays = new Set(records.filter((r) => r.isDuty && r.hours > 0).map((r) => r.refDate)).size;
  const cases = data.caseCount.get(member.discordId) || 0;
  const daysInRank = since ? time.now().diff(time.toTz(since), "day", true) : 0;
  const unknownSince = !member.positionSince; // ไม่รู้วันที่ได้ยศจริง (ใช้วันสมัครแทน)

  const checks = [];
  // เงื่อนไขที่ตั้งเป็น 0 / ไม่ใส่ = ไม่ใช้ (เช่น อาสา → นักเรียน ใช้แค่ "เข้าเวร 7 วัน")
  if (stage.minCases > 0) {
    checks.push({
      key: "cases",
      label: `เคสงานดำ ≥ ${stage.minCases} (ไม่รวมแท็ก)`,
      value: `${cases}/${stage.minCases}`,
      ok: cases >= stage.minCases,
    });
  }
  if (stage.minHours > 0) {
    checks.push({
      key: "hours",
      label: stage.hoursSincePromotion
        ? `ชั่วโมงเวรหลังได้ยศ${stage.fromPosition} ≥ ${stage.minHours} ชม.`
        : `ชั่วโมงเวรรวม ≥ ${stage.minHours} ชม.`,
      value: `${fmtHours(hours)} / ${stage.minHours} ชม.`,
      ok: hours >= stage.minHours,
    });
  }
  if (stage.minDutyDays > 0) {
    checks.push({
      key: "days",
      label: `เข้าเวร ≥ ${stage.minDutyDays} วัน`,
      value: `${dutyDays}/${stage.minDutyDays} วัน`,
      ok: dutyDays >= stage.minDutyDays,
    });
  }
  if (stage.minDaysInRankMoreThan > 0) {
    checks.push({
      key: "rank",
      label: `ดำรงยศ${stage.fromPosition} > ${stage.minDaysInRankMoreThan} วัน`,
      value: `${Math.floor(daysInRank)}/${stage.minDaysInRankMoreThan} วัน${unknownSince ? " ⚠️" : ""}`,
      ok: daysInRank > stage.minDaysInRankMoreThan,
    });
  }

  // ผลสอบจากเว็บ (ถ้าตั้ง examLinks ไว้)
  const sinceMs = member.positionSince ? time.toTz(member.positionSince).valueOf() : null;
  const myExams = data.examBy.get(member.discordId) || [];
  const examChecks = (stage.examLinks || []).map((link) => {
    const hit = myExams
      .filter((a) => linkMatches(link, a) && (!sinceMs || (a.submittedAt || 0) >= sinceMs))
      .sort((a, b) => (b.score || 0) - (a.score || 0))[0];
    return {
      label: link.label || link.titleContains || `ข้อสอบ #${link.examId}`,
      ok: !!hit,
      value: hit ? `${fmtScore(hit.score)}/${fmtScore(hit.totalScore)}` : "ยังไม่ผ่าน",
    };
  });
  const examsPassed = examChecks.length > 0 && examChecks.every((c) => c.ok);

  return {
    member,
    examChecks,
    examsPassed,
    cases,
    hours: round2(hours),
    dutyDays,
    daysInRank,
    unknownSince,
    checks,
    eligible: checks.every((c) => c.ok),
  };
}

/** ผลของทุกสเตจ: [{ stage, eligible: [...], pending: [...] }] */
async function evaluateAll() {
  const data = await loadData();
  return stages().map((stage) => {
    const pool = data.members.filter((m) => m.position === stage.fromPosition);
    const results = pool.map((m) => evaluateMember(m, stage, data));
    const byProgress = (a, b) => b.cases - a.cases || b.hours - a.hours;
    return {
      stage,
      eligible: results.filter((r) => r.eligible).sort(byProgress),
      pending: results.filter((r) => !r.eligible).sort(byProgress),
    };
  });
}

/** ความคืบหน้าของคนเดียว (ทุกสเตจที่ตรงกับตำแหน่งปัจจุบันของเขา) */
async function evaluateOne(member) {
  const data = await loadData();
  return stages()
    .filter((stage) => stage.fromPosition === member.position)
    .map((stage) => ({ stage, result: evaluateMember(member, stage, data) }));
}

// ---------- Embeds ----------

function conditionLines(stage) {
  const lines = [];
  if (stage.minCases > 0) lines.push(`• มีผลงานเคสงานดำอย่างน้อย **${stage.minCases}** เคส (ไม่รวมแท็ก)`);
  if (stage.minHours > 0) {
    lines.push(
      stage.hoursSincePromotion
        ? `• หลังจากได้รับยศ${stage.fromPosition} ต้องมีชั่วโมงเข้าเวรสะสมอย่างน้อย **${stage.minHours}** ชั่วโมง`
        : `• มีชั่วโมงเข้าเวรรวมอย่างน้อย **${stage.minHours}** ชั่วโมง`
    );
  }
  if (stage.minDutyDays > 0) lines.push(`• ต้องเข้าเวรอย่างน้อย **${stage.minDutyDays}** วัน เป็นขั้นต่ำ`);
  if (stage.minDaysInRankMoreThan > 0) {
    lines.push(`• ต้องดำรงตำแหน่งยศ${stage.fromPosition}มากกว่า **${stage.minDaysInRankMoreThan}** วัน`);
  }
  return lines.join("\n");
}

function personLine(i, r) {
  const has = (k) => r.checks.some((c) => c.key === k);
  const parts = [`**${i + 1}.** <@${r.member.discordId}> (${r.member.gameName})`];
  if (has("cases")) parts.push(`เคส ${r.cases}`);
  if (has("hours")) parts.push(fmtHours(r.hours));
  if (r.dutyDays > 0) parts.push(`${r.dutyDays} วัน`);
  if (r.examChecks && r.examChecks.length) {
    const ok = r.examChecks.filter((c) => c.ok).length;
    parts.push(`📝 สอบผ่าน ${ok}/${r.examChecks.length}${r.examsPassed ? " ✅" : ""}`);
  }
  return parts.join(" · ");
}

/** แบ่งบรรทัดเป็นก้อนไม่เกิน limit ตัวอักษร (ข้อจำกัดของ description embed) */
function chunkLines(lines, limit = 3800) {
  const chunks = [];
  let cur = "";
  for (const line of lines) {
    if ((cur + "\n" + line).length > limit) {
      chunks.push(cur);
      cur = line;
    } else {
      cur = cur ? cur + "\n" + line : line;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function buildEmbeds(evaluated) {
  const out = [];
  for (const { stage, eligible, pending } of evaluated) {
    const exams = stage.exams || [];
    const header =
      `**คุณสมบัติการเลื่อนยศ**\n${conditionLines(stage)}\n\n` +
      (exams.length ? `**การทดสอบเลื่อนยศ**\n${exams.map((e) => `• ${e}`).join("\n")}\n\n` : "");

    const listTitle = `✅ **รายชื่อผู้มีสิทธิ์สอบ (${eligible.length} คน)**`;
    const lines = eligible.length ? eligible.map((r, i) => personLine(i, r)) : ["*ยังไม่มีผู้ผ่านเกณฑ์ในขณะนี้*"];
    const chunks = chunkLines(lines, 4096 - header.length - listTitle.length - 60);

    chunks.forEach((chunk, idx) => {
      const embed = new EmbedBuilder().setColor(0x57f287);
      if (idx === 0) {
        embed.setTitle(`🎖️ ${stage.title}`).setDescription(`${header}${listTitle}\n${chunk}`);
      } else {
        embed.setDescription(chunk);
      }
      if (idx === chunks.length - 1) {
        embed.setFooter({
          text: `อยู่ระหว่างสะสม ${pending.length} คน · อัปเดตล่าสุด ${time.displayThaiDateTime()}`,
        });
      }
      out.push(embed);
    });
  }
  if (out.length === 0) {
    out.push(new EmbedBuilder().setColor(0xed4245).setDescription("ยังไม่ได้ตั้งค่าเงื่อนไขเลื่อนยศใน config.json (promotions)"));
  }
  return out.slice(0, 10);
}

function pingContent() {
  const id = config.promotionPingRoleId;
  return id && !String(id).startsWith("ใส่_") ? `||<@&${id}>||` : "";
}

function rolePing() {
  const id = config.promotionPingRoleId;
  return id && !String(id).startsWith("ใส่_") ? { roles: [id] } : { parse: [] };
}

function eligibleMap(evaluated) {
  const map = {};
  for (const { stage, eligible } of evaluated) map[stage.id] = eligible.map((r) => r.member.discordId);
  return map;
}

// ---------- โพสต์ / รีเฟรช ----------

/** โพสต์ประกาศใหม่ (แท็กยศตามที่ตั้งไว้) และจำข้อความไว้ให้บอทอัปเดตสดต่อ */
async function postAnnouncement(channel) {
  const evaluated = await evaluateAll();
  const msg = await channel.send({
    content: pingContent(),
    embeds: buildEmbeds(evaluated),
    allowedMentions: rolePing(),
  });
  await db.setState(STATE_PANEL, JSON.stringify({ channelId: channel.id, messageId: msg.id }));
  await db.setState(STATE_ELIGIBLE, JSON.stringify(eligibleMap(evaluated)));
  return { message: msg, evaluated };
}

/**
 * อัปเดตข้อความประกาศที่ปักไว้ให้เป็นข้อมูลล่าสุด
 * ถ้ามีคน "เพิ่งผ่านเกณฑ์" ตั้งแต่ครั้งก่อน จะส่งข้อความแจ้งใหม่ในห้องเดียวกัน (แท็กยศ) 1 ข้อความ
 */
async function refresh(client) {
  const raw = await db.getState(STATE_PANEL);
  if (!raw) return null;
  let panel;
  try { panel = JSON.parse(raw); } catch { return null; }

  try {
    const channel = await client.channels.fetch(panel.channelId);
    const message = await channel.messages.fetch(panel.messageId);
    const evaluated = await evaluateAll();
    await message.edit({ embeds: buildEmbeds(evaluated) });

    let prev = {};
    try { prev = JSON.parse((await db.getState(STATE_ELIGIBLE)) || "{}"); } catch { prev = {}; }
    const now = eligibleMap(evaluated);
    const fresh = [];
    for (const { stage, eligible } of evaluated) {
      const had = new Set(prev[stage.id] || []);
      const added = eligible.filter((r) => !had.has(r.member.discordId));
      if (added.length) fresh.push({ stage, added });
    }
    if (fresh.length) {
      const text = fresh
        .map(({ stage, added }) => `🎖️ **${stage.title}** — ผ่านเกณฑ์เพิ่ม: ${added.map((r) => `<@${r.member.discordId}>`).join(" ")}`)
        .join("\n");
      await channel.send({
        content: `${pingContent()}\n🔔 **มีผู้มีสิทธิ์สอบเลื่อนยศเพิ่ม**\n${text}`.slice(0, 2000),
        allowedMentions: { ...rolePing(), users: fresh.flatMap(({ added }) => added.map((r) => r.member.discordId)) },
      });
    }
    await db.setState(STATE_ELIGIBLE, JSON.stringify(now));
    return evaluated;
  } catch (err) {
    console.error("[สอบเลื่อนยศ] อัปเดตประกาศไม่สำเร็จ:", err.message);
    return null;
  }
}

let timer = null;
function startAutoRefresh(client) {
  const minutes = Number(config.promotionRefreshMinutes) || 30;
  if (timer) clearInterval(timer);
  timer = setInterval(() => tick(client), minutes * 60 * 1000);
  tick(client);
}

/** ห้องประกาศที่กำหนดไว้ใน config (promotionChannelId) — ว่าง/ยังเป็น ใส่_ = ยังไม่ได้ตั้ง */
function configuredChannelId() {
  const id = config.promotionChannelId;
  return id && !String(id).startsWith("ใส่_") && id !== "-" ? String(id) : null;
}

/**
 * ถ้ากำหนดห้องไว้และยังไม่เคยมีประกาศ (หรือประกาศเดิมถูกลบ/อยู่ผิดห้อง) → โพสต์ลงห้องที่กำหนดให้อัตโนมัติ
 * ไม่งั้นแค่อัปเดตข้อความเดิม
 */
async function tick(client) {
  try {
    const channelId = configuredChannelId();
    if (channelId) {
      let ok = false;
      try {
        const raw = JSON.parse((await db.getState(STATE_PANEL)) || "null");
        if (raw && raw.channelId === channelId) {
          const ch = await client.channels.fetch(channelId);
          await ch.messages.fetch(raw.messageId);
          ok = true;
        }
      } catch { ok = false; }
      if (!ok) {
        const channel = await client.channels.fetch(channelId);
        await postAnnouncement(channel);
        console.log("[สอบเลื่อนยศ] โพสต์ประกาศลงห้องที่กำหนดแล้ว");
        return;
      }
    }
    await refresh(client);
  } catch (err) {
    console.error("[สอบเลื่อนยศ] ทำงานอัตโนมัติไม่สำเร็จ:", err.message);
  }
}

/** Embed ความคืบหน้าส่วนตัว (ใช้กับ /เช็คเลื่อนยศ) */
function progressEmbeds(member, items) {
  return items.map(({ stage, result }) => {
    const lines = result.checks.map((c) => `${c.ok ? "✅" : "❌"} ${c.label}\n　　↳ ${c.value}`);
    if (result.examChecks.length) {
      lines.push("", "**📝 ผลสอบจากเว็บข้อสอบ**");
      for (const c of result.examChecks) lines.push(`${c.ok ? "✅" : "❌"} ${c.label}\n　　↳ ${c.value}`);
    }
    const note = result.unknownSince
      ? "\n⚠️ ระบบยังไม่ทราบวันที่ได้รับยศจริง จึงนับจากวันที่สมัคร — ให้แอดมินตั้งด้วย /ตั้งวันที่ได้รับยศ"
      : "";
    return new EmbedBuilder()
      .setColor(result.eligible ? 0x57f287 : 0xfaa61a)
      .setTitle(`🎖️ ${stage.title}`)
      .setDescription(
        `${lines.join("\n")}\n\n` +
          (result.eligible
            ? result.examsPassed
              ? "**🏅 ผ่านเกณฑ์และสอบผ่านครบแล้ว — พร้อมเลื่อนยศ**"
              : "**🎉 คุณผ่านเกณฑ์แล้ว — มีสิทธิ์สอบเลื่อนยศ**"
            : "**ยังไม่ผ่านเกณฑ์ครบทุกข้อ**") +
          ((stage.exams || []).length ? `\n\n**การทดสอบ**\n${stage.exams.map((e) => `• ${e}`).join("\n")}` : "") +
          note
      )
      .setFooter({ text: `${member.gameName} · ${time.displayThaiDateTime()}` });
  });
}

/** สรุปสั้นๆ ใต้หน้า "ข้อมูลการทำงาน" — ว่างถ้าตำแหน่งนี้ไม่มีเงื่อนไขเลื่อนยศ */
function summaryText(member, items) {
  if (!items.length) return "";
  return items
    .map(({ stage, result }) => {
      const lines = result.checks.map((c) => `> ${c.ok ? "✅" : "❌"} ${c.label} — \`${c.value}\``);
      if (result.examChecks.length) {
        for (const c of result.examChecks) lines.push(`> ${c.ok ? "📝✅" : "📝❌"} ${c.label} — \`${c.value}\``);
      }
      const head = result.eligible
        ? result.examsPassed ? "🏅 **สอบผ่านครบ พร้อมเลื่อนยศ**" : "🎉 **มีสิทธิ์สอบเลื่อนยศแล้ว**"
        : "**ยังไม่ครบเกณฑ์**";
      return `🎖️ **เลื่อนยศ ${stage.title}** — ${head}\n${lines.join("\n")}`;
    })
    .join("\n\n");
}

module.exports = {
  linksForAttempt,
  summaryText,
  stages,
  evaluateAll,
  evaluateOne,
  buildEmbeds,
  postAnnouncement,
  refresh,
  startAutoRefresh,
  progressEmbeds,
};
