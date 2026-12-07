const { EmbedBuilder } = require("discord.js");
const config = require("../../config.json");
const db = require("./db");
const time = require("./time");
const promotion = require("./promotion");

/**
 * แจ้งผลสอบจากเว็บข้อสอบออนไลน์ลง Discord
 *
 * เว็บข้อสอบใช้ฐานข้อมูลก้อนเดียวกับบอท (ตาราง attempts) — เมื่อมีคนสอบเสร็จ (ส่งแล้ว/หมดเวลา)
 * บอทจะโพสต์สรุปผลลงห้องที่ตั้งไว้ใน config.json → "examNotify"
 *
 *   "examNotify": {
 *     "channelId": "ใส่_CHANNEL_ID",   // ห้องที่จะแจ้งผลสอบ (ยังเป็น ใส่_ / ว่าง = ปิดระบบนี้)
 *     "pingUser": false,               // true = แท็กผู้สอบด้วย
 *     "intervalSeconds": 30,           // ความถี่ในการเช็คผลสอบใหม่
 *     "maxAgeHours": 24                // ผลสอบที่เก่ากว่านี้จะไม่แจ้ง (กันส่งย้อนหลังเป็นชุดตอนเปิดใช้ครั้งแรก)
 *   }
 *
 * บอทจำว่ารายการไหนแจ้งแล้วด้วยคอลัมน์ attempts.bot_notified จึงไม่ส่งซ้ำแม้รีสตาร์ท
 */

const cfg = () => config.examNotify || {};

function channelId() {
  const id = cfg().channelId;
  return id && !String(id).startsWith("ใส่_") && id !== "-" ? String(id) : null;
}

const fmt = (n) => (n == null ? "-" : String(Math.round(n * 100) / 100));

function buildEmbed(a, member) {
  const expired = a.status === "expired";
  const color = a.passed ? 0x57f287 : expired ? 0xfaa61a : 0xed4245;
  const title = a.passed ? "✅ ผลสอบ: ผ่าน" : expired ? "⏰ ผลสอบ: หมดเวลา (ไม่ผ่าน)" : "❌ ผลสอบ: ไม่ผ่าน";
  const who = member
    ? `<@${a.discordId}>\n${member.gameName}${member.position ? ` · ${member.position}` : ""}${member.badgeNumber ? ` · #${member.badgeNumber}` : ""}`
    : `<@${a.discordId}>`;
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(`**${a.examTitle || "ข้อสอบ"}**`)
    .addFields(
      { name: "ผู้สอบ", value: who, inline: true },
      { name: "คะแนน", value: `**${fmt(a.score)}** / ${fmt(a.totalScore)}`, inline: true },
      { name: "สถานะ", value: expired ? "หมดเวลา" : "ส่งข้อสอบแล้ว", inline: true }
    )
    .setFooter({ text: `ส่งเมื่อ ${time.toTz(new Date(a.submittedAt || a.startedAt || Date.now()).toISOString()).format("D/M/YYYY HH:mm")} น.` });

  // ข้อสอบนี้เป็นเงื่อนไขของสเตจเลื่อนยศไหนบ้าง
  const links = promotion.linksForAttempt(member, a);
  if (links.length) {
    embed.addFields({
      name: "🎖️ ข้อสอบเลื่อนยศ",
      value: links
        .map(({ stage, link }) => `${stage.title} — ${link.label || "ข้อสอบ"}: ${a.passed ? "**ผ่านแล้ว**" : "ยังไม่ผ่าน"}`)
        .join("\n")
        .slice(0, 1000),
    });
  }
  return embed;
}

let running = false;
let timer = null;

async function tick(client) {
  if (running) return;
  const chId = channelId();
  if (!chId) return;
  running = true;
  try {
    const maxAgeMs = (Number(cfg().maxAgeHours) || 24) * 3600 * 1000;
    const list = await db.getUnnotifiedExamAttempts(Date.now() - maxAgeMs);
    if (!list.length) return;

    const channel = await client.channels.fetch(chId).catch(() => null);
    if (!channel) {
      console.error(`[ผลสอบ] ไม่พบห้อง ${chId} (ตรวจ examNotify.channelId และสิทธิ์ของบอท)`);
      return;
    }

    let anyPassedLinked = false;
    for (const a of list) {
      const member = await db.findMember(a.discordId).catch(() => null);
      try {
        await channel.send({
          content: cfg().pingUser ? `<@${a.discordId}>` : undefined,
          embeds: [buildEmbed(a, member)],
          allowedMentions: cfg().pingUser ? { users: [a.discordId] } : { parse: [] },
        });
      } catch (err) {
        console.error("[ผลสอบ] ส่งแจ้งผลสอบไม่สำเร็จ จะลองใหม่รอบหน้า:", err.message);
        break;
      }
      await db.markExamAttemptNotified(a.id);
      if (a.passed && promotion.linksForAttempt(member, a).length) anyPassedLinked = true;
    }
    // มีคนสอบผ่านข้อสอบเลื่อนยศ → อัปเดตประกาศรายชื่อเลื่อนยศทันที ไม่ต้องรอรอบ
    if (anyPassedLinked) await promotion.refresh(client).catch(() => {});
  } catch (err) {
    console.error("[ผลสอบ] เช็คผลสอบใหม่ไม่สำเร็จ:", err.message);
  } finally {
    running = false;
  }
}

function start(client) {
  if (timer) clearInterval(timer);
  if (!channelId()) {
    console.log("[ผลสอบ] ยังไม่ได้ตั้ง examNotify.channelId — ข้ามการแจ้งผลสอบ");
    return;
  }
  const sec = Math.max(10, Number(cfg().intervalSeconds) || 30);
  timer = setInterval(() => tick(client), sec * 1000);
  tick(client);
  console.log(`[ผลสอบ] เปิดแจ้งผลสอบเว็บข้อสอบลงห้อง ${channelId()} (ทุก ${sec} วินาที)`);
}

module.exports = { start, tick, buildEmbed };
