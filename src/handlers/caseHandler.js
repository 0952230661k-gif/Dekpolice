const {
  AttachmentBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  MessageFlags,
  UserSelectMenuBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require("discord.js");
const config = require("../../config.json");
const db = require("../utils/db");
const embeds = require("../utils/embeds");
const { isAdmin } = require("../utils/permissions");
const time = require("../utils/time");
const promotion = require("../utils/promotion");
const caseStats = require("../utils/caseStats");
const { EmbedBuilder } = require("discord.js");

const MENTION_RE = /<@!?(\d{15,25})>/g;

/**
 * แปลงข้อความเป็นข้อมูลเคส — ไม่มีชื่อคดีแล้ว พิมพ์แค่แท็กผู้ช่วยเหลือ
 *   แท็กเพื่อนร่วมเคส — all = ทุกคนที่กำลังเข้าเวร, เดิม = ทีมเดียวกับเคสล่าสุดของคุณ
 * จะแท็ก/พิมพ์ all/เดิม ไว้บรรทัดไหนก็ได้ ข้อความอื่นนอกจากนี้จะถูกข้าม
 * (ไม่มีระบบค่าปรับแล้ว — บรรทัดที่เป็นตัวเลขล้วนจากความเคยชินเก่าจะถูกข้ามไป)
 */
const KIDNAP_TYPE = "อุ้มห่อ";

async function parseCaseText(text, ownerId, { kidnap: isKidnapRoom = false, story: storyMode = false } = {}) {
  const lines = String(text || "").split("\n").map((l) => l.trim());
  const rest = lines;

  let wantAll = false;
  let wantSame = false;
  const ids = new Set();

  for (const line of rest) {
    if (!line) continue;
    if (/^[\d,.\s]+$/.test(line)) continue; // บรรทัดตัวเลขล้วน (เดิมคือค่าปรับ) ไม่ใช้แล้ว
    if (/(^|\s)all(\s|$)/i.test(line)) wantAll = true;
    if (/(^|\s)เดิม(\s|$)/.test(line)) wantSame = true;
    for (const m of line.matchAll(MENTION_RE)) ids.add(m[1]);
  }

  // เคสอุ้มห่อใช้ "เวลาสตอรี่" แทนเวรปกติทั้งหมด: ห้องเคสอุ้มห่อดึงทุกคนที่อยู่ในสตอรี่เข้าเคสเสมอ, all = ทุกคนในสตอรี่,
  // และแท็กได้เฉพาะคนที่อยู่ในสตอรี่เท่านั้น (คนอื่นไปอยู่ใน notInStory)
  let storyIds = null;
  if (storyMode) {
    storyIds = new Set((await db.getAllOpenStory()).map((r) => r.discordId));
    if (wantAll || isKidnapRoom) for (const id of storyIds) ids.add(id);
  } else if (isKidnapRoom || wantAll) {
    // all = ทุกคนที่เข้าเวรอยู่ (ไม่รวมคนที่อยู่ วอ.12) ยกเว้นคนที่ตั้งสถานะ วอ.12 (ไม่อยู่หน้าจอ)
    const afk = new Set(await db.getAfkIds());
    for (const d of await db.getAllOpenDuty()) if (!afk.has(d.discordId)) ids.add(d.discordId);
  }
  if (wantSame) {
    const last = await db.getLastCaseByOwner(ownerId);
    if (last) last.participants.forEach((p) => ids.add(p));
  }
  ids.delete(ownerId);

  // ต้องมีชื่อในรายชื่อ (ตาราง members) เท่านั้น — คนที่ไม่อยู่ในรายชื่อจะถูกแยกไว้ใน unregistered
  const participants = [];
  const unregistered = [];
  const notInStory = [];
  for (const id of ids) {
    if (storyIds && !storyIds.has(id)) {
      notInStory.push(id);
      continue;
    }
    if (await db.findMember(id)) participants.push(id);
    else unregistered.push(id);
  }
  return { participants, unregistered, notInStory, caseType: isKidnapRoom ? KIDNAP_TYPE : null };
}

async function ownerInfo(guild, c) {
  const member = await guild.members.fetch(c.ownerId).catch(() => null);
  // ชื่อที่แสดงในเคสมาจากรายชื่อ (members) เท่านั้น ไม่ใช้ชื่อ Discord
  const names = {};
  for (const id of new Set([c.ownerId, c.cancelledBy, ...c.participants].filter(Boolean))) {
    const reg = await db.findMember(id).catch(() => null);
    if (reg) {
      const base = reg.position ? `[${reg.position}] ${reg.gameName}` : reg.gameName; // ขึ้นยศตามรายชื่อ
      names[id] = reg.badgeNumber ? `${embeds.formatBadge(reg.badgeNumber)} ${base}` : base; // เลขประจำตัว → ยศ → ชื่อ
    }
  }
  return {
    ownerName: names[c.ownerId] || "เจ้าหน้าที่",
    ownerAvatarUrl: member?.displayAvatarURL({ size: 256 }) || null,
    names,
  };
}

/** แบ่งรายชื่อแท็กเป็นก้อนละไม่เกิน maxLen ตัวอักษร (และไม่เกิน 100 คนต่อก้อนตามลิมิต allowedMentions) */
function chunkMentions(ids, maxLen) {
  const chunks = [];
  let cur = { ids: [], text: "" };
  for (const id of ids) {
    const piece = `<@${id}>`;
    if (cur.ids.length > 0 && (cur.text.length + piece.length + 1 > maxLen || cur.ids.length >= 100)) {
      chunks.push(cur);
      cur = { ids: [], text: "" };
    }
    cur.ids.push(id);
    cur.text += (cur.text ? " " : "") + piece;
  }
  if (cur.ids.length > 0) chunks.push(cur);
  return chunks;
}

/** ฟังข้อความในห้องบันทึกคดี แล้วแปลงเป็น embed + ปุ่ม */
async function handleMessage(message) {
  // มี 2 ห้อง: ห้องส่งเคสปกติ (caseChannelId) และห้องส่งเคสอุ้มห่อ (kidnapCaseChannelId) — ประเภทคดีดูจากห้องที่ส่ง
  const validId = (id) => id && !String(id).startsWith("ใส่_");
  const isKidnapRoom = validId(config.kidnapCaseChannelId) && message.channelId === config.kidnapCaseChannelId;
  const isNormalRoom = validId(config.caseChannelId) && message.channelId === config.caseChannelId;
  if (message.author.bot || !message.guild || (!isKidnapRoom && !isNormalRoom)) return;
  const channelId = message.channelId;

  // ส่งไม่ผ่าน: ลบข้อความต้นฉบับ (รวมรูปที่แนบ) ทิ้งทุกกรณี แล้วแจ้งเหตุผลชั่วคราวพร้อมข้อความเดิม จะได้พิมพ์ส่งใหม่ได้
  const reject = async (text) => {
    const original = String(message.content || "").replace(/`/g, "'").slice(0, 300);
    await message.delete().catch(() => {});
    const warn = await message.channel
      .send({
        content: `<@${message.author.id}> ${text}${original ? `\n**ข้อความเดิมของคุณ**\n\`\`\`\n${original}\n\`\`\`` : ""}`,
        allowedMentions: { parse: [] },
      })
      .catch(() => null);
    if (warn) setTimeout(() => warn.delete().catch(() => {}), 30000);
  };

  // เจ้าของเคสต้องอยู่ในรายชื่อ ไม่งั้นส่งเคสไม่ได้
  if (!(await db.findMember(message.author.id))) {
    return reject("❌ คุณยังไม่มีชื่อในรายชื่อ จึงส่งเคสไม่ได้ กรุณาติดต่อแอดมินเพื่อเพิ่มชื่อก่อน");
  }

  // ห้องเคสอุ้มห่อ: คนส่งต้องอยู่ใน "เวลาสตอรี่" (เข้าด้วย OTP ที่แอดมินเปิด)
  if (isKidnapRoom && !(await db.findOpenStory(message.author.id))) {
    return reject("❌ ต้องเข้า **เวลาสตอรี่อุ้ม** ก่อน (กดปุ่มเข้าสตอรี่ + ใส่ OTP จากแอดมิน) ถึงจะส่งเคสอุ้มห่อได้");
  }
  const parsed = await parseCaseText(message.content, message.author.id, { kidnap: isKidnapRoom, story: isKidnapRoom });
  if (parsed.notInStory?.length > 0) {
    return reject(
      `❌ เคสอุ้มห่อแท็กได้เฉพาะคนที่อยู่ใน **เวลาสตอรี่** — คนเหล่านี้ไม่ได้อยู่ในสตอรี่: ${parsed.notInStory.map((id) => `<@${id}>`).join(" ")}\nให้เขาเข้าสตอรี่ด้วย OTP ก่อน หรือเอาออกจากข้อความ`
    );
  }
  if (parsed.unregistered.length > 0) {
    return reject(
      `❌ ส่งเคสไม่ได้ มีคนที่ไม่อยู่ในรายชื่อ: ${parsed.unregistered.map((id) => `<@${id}>`).join(" ")}\nแท็กเฉพาะคนที่มีชื่อในรายชื่อเท่านั้น หรือให้แอดมินเพิ่มชื่อก่อน`
    );
  }
  // ไม่มีชื่อคดีแล้ว: ต้องมีอย่างใดอย่างหนึ่ง คือแนบรูป หรือแท็กผู้ช่วยเหลือ (กันข้อความคุยเล่นกลายเป็นเคส)
  if (parsed.participants.length === 0 && message.attachments.size === 0) {
    return reject(
      isKidnapRoom
        ? "⚠️ ตอนนี้ไม่มีใครอยู่ในสตอรี่ให้ดึงเข้าเคส — ต้องแนบรูป และ/หรือแท็กคนช่วยเหลือ"
        : "⚠️ ต้องแนบรูป และ/หรือแท็กคนช่วยเหลือ\n```\n@คนที่มาช่วย  หรือพิมพ์ all / เดิม\n```"
    );
  }

  // ดาวน์โหลดรูปไว้ก่อนลบข้อความต้นฉบับ (ลบแล้วลิงก์รูปจะหมดอายุ)
  const files = [];
  let imageName = null;
  const img = message.attachments.find((a) => (a.contentType || "").startsWith("image/")) || message.attachments.first();
  if (img) {
    try {
      const res = await fetch(img.url);
      const buf = Buffer.from(await res.arrayBuffer());
      imageName = (img.name || "case.png").replace(/[^\w.\-]/g, "_");
      files.push(new AttachmentBuilder(buf, { name: imageName }));
    } catch (err) {
      console.error("[case] ดาวน์โหลดรูปไม่สำเร็จ:", err.message);
    }
  }

  const caseData = {
    channelId,
    messageId: "pending",
    ownerId: message.author.id,
    title: "",
    participants: parsed.participants,
    caseType: parsed.caseType,
    imageName,
    createdAt: new Date().toISOString(),
  };
  const id = await db.addCase(caseData);
  caseData.id = id;

  const info = await ownerInfo(message.guild, caseData);
  // คดีอุ้มห่อ: แท็กเรียกทุกคนที่เข้าเวรตอนนั้นจริง (ปกติเคสไม่แจ้งเตือนใคร) — แบ่งข้อความตามลิมิต 2000 ตัวอักษรของ Discord
  const pingChunks = caseData.caseType ? chunkMentions(caseData.participants, 1700) : [];
  const header = caseData.caseType
    ? `🚨 **คดี${caseData.caseType}** — เรียกทุกคนที่อยู่ในสตอรี่ (${caseData.participants.length} คน)${pingChunks[0] ? `\n${pingChunks[0].text}` : ""}`
    : undefined;
  const sent = await message.channel.send({
    content: header,
    embeds: [embeds.caseEmbed(caseData, { ...info, imageName })],
    components: [embeds.caseRow()],
    files,
    allowedMentions: pingChunks[0] ? { users: pingChunks[0].ids } : { parse: [] },
  });
  for (const chunk of pingChunks.slice(1)) {
    await message.channel.send({ content: chunk.text, allowedMentions: { users: chunk.ids } }).catch(() => {});
  }

  await db.setCaseMessage(id, sent.id);
  await message.delete().catch(() => {}); // ลบข้อความต้นฉบับให้ห้องสะอาด
}

// ชื่อเรียกเคสในข้อความ: เคสเก่าที่มีชื่อคดีใช้ชื่อเดิม เคสใหม่ใช้เลขคดี
function caseLabel(c) {
  return c.title ? `"${c.title}"` : `#${c.id}`;
}

function canManage(interaction, c) {
  return interaction.user.id === c.ownerId || isAdmin(interaction);
}

function nameOf(interaction) {
  return interaction.member?.displayName || interaction.user.username;
}

async function showMyInfo(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const member = await db.findMember(interaction.user.id);
  if (!member) {
    return interaction.editReply({ embeds: [embeds.errorEmbed("คุณยังไม่ได้เป็นสมาชิกในระบบ กรุณาติดต่อแอดมินเพื่อเพิ่มชื่อคุณ")] });
  }
  const logs = await db.getDutyLogs(interaction.user.id);
  const hours = time.summarizeLogs(logs);
  hours.hoursMonth += await db.getArchivedMonthHours(interaction.user.id); // รวมรอบที่เคลียร์รายสัปดาห์ไปแล้ว เริ่ม 0 ใหม่ทุกต้นเดือน
  const cases = await caseStats.myInfo(interaction.user.id);
  const detail = await caseStats.personDetail(interaction.user.id, 0);
  let promo = "";
  try {
    promo = promotion.summaryText(member, await promotion.evaluateOne(member));
  } catch (err) {
    console.error("[สอบเลื่อนยศ] สรุปในข้อมูลการทำงานไม่สำเร็จ:", err.message);
  }

  const open = await db.findOpenDuty(interaction.user.id);
  if (open) {
    // เวรที่ยังเปิดอยู่นับถึงเดี๋ยวนี้ด้วย (หักเวลา วอ.12) ไม่ต้องรอออกเวรก่อนถึงจะเห็นชั่วโมง
    const live = time.liveOpenHours(open.checkIn, await db.getPausedMs(interaction.user.id));
    hours.hoursToday += live.today;
    hours.hoursWeek += live.week;
    hours.hoursMonth += live.month;
  }
  const afk = (await db.getAfkIds()).includes(interaction.user.id);
  const statusText = open ? (afk ? "💤 ไม่อยู่หน้าจอ" : "🟢 เข้าเวร") : "🔻 ออกเวร";

  const tenureDays = time.daysSince(member.registeredAt);

  await interaction.editReply({
    embeds: [
      embeds.workInfoEmbed({
        badgeNumber: member.badgeNumber,
        displayName: nameOf(interaction),
        avatarUrl: interaction.user.displayAvatarURL({ size: 256 }),
        statusText,
        tenureDays,
        hours,
        cases,
        detail,
        promo,
        fmt: caseStats.fmtMinutes,
      }),
    ],
  });
}

async function showRanking(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const board = await caseStats.leaderboard();
  const medals = ["🥇", "🥈", "🥉"];
  const top = board.slice(0, 10);
  const lines = top.map(
    (r, i) => `${medals[i] || `**${i + 1}.**`} <@${r.id}> — สัปดาห์นี้ \`${r.weekTotal}\` (ทำเอง ${r.weekOwn} · ช่วย ${r.weekHelped}) · เดือนนี้ \`${r.monthTotal}\``
  );
  const mine = board.findIndex((r) => r.id === interaction.user.id);
  const embed = new EmbedBuilder()
    .setColor(0xfee75c)
    .setTitle("🏆 อันดับเคส")
    .setDescription(lines.length ? lines.join("\n") : "ยังไม่มีข้อมูลเคส")
    .setFooter({ text: mine >= 0 ? `อันดับของคุณ: ${mine + 1} จาก ${board.length} คน` : "คุณยังไม่มีเคส" });
  await interaction.editReply({ embeds: [embed] });
}

/** เมนูเลือกคน (แอดมิน) สำหรับค้นเคสรายคน */
function findPersonMenu() {
  return new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder().setCustomId("case_sel_find").setPlaceholder("เลือกคนที่จะดูเคส").setMinValues(1).setMaxValues(1)
  );
}

async function showFindPerson(interaction) {
  if (!isAdmin(interaction)) {
    return interaction.reply({ embeds: [embeds.errorEmbed("ปุ่มนี้สำหรับแอดมินเท่านั้น")], flags: MessageFlags.Ephemeral });
  }
  return interaction.reply({
    content: "🔍 **ค้นยอดเคสรายคน** — เลือกคนที่ต้องการดู",
    components: [findPersonMenu()],
    flags: MessageFlags.Ephemeral,
  });
}

/** เลือกคนแล้ว → แสดงยอดเคสของคนนั้น (เมนูยังอยู่ ให้เลือกคนถัดไปต่อได้เลย) */
async function showPersonDetail(interaction) {
  if (!isAdmin(interaction)) {
    return interaction.update({ content: "❌ เฉพาะแอดมินเท่านั้น", embeds: [], components: [] });
  }
  const id = interaction.values[0];
  const d = await caseStats.personDetail(id);
  const reg = await db.findMember(id).catch(() => null);
  const name = reg ? `${reg.badgeNumber ? embeds.formatBadge(reg.badgeNumber) + " " : ""}${reg.gameName}` : null;

  const guildId = interaction.guildId || interaction.guild?.id;
  const lines = d.recent.map((r) => {
    const when = time.toTz(r.createdAt).format("DD/MM HH:mm");
    const role = r.role === "own" ? "👮 ทำเอง" : "🤝 ช่วย";
    const type = r.caseType ? ` · 🚨 ${r.caseType}` : "";
    const link = guildId ? ` — [ดูเคส](https://discord.com/channels/${guildId}/${r.channelId}/${r.messageId})` : "";
    return `\`${when}\` ${role}${type}${link}`;
  });

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`🔍 เคสของ ${name || "สมาชิก"}`)
    .setDescription(
      `<@${id}>${reg ? "" : " *(ไม่อยู่ในรายชื่อสมาชิกแล้ว)*"}\n\n` +
        `**📋 เคสทั่วไป**\n` +
        `> 👮 ทำเอง: \`${d.general.own}\`\n> 🤝 เพื่อนแท็ก: \`${d.general.tagged}\`\n> ➕ รวม (ทำเอง + เพื่อนแท็ก): **${d.general.total}** เคส\n\n` +
        `**🚨 คดีอุ้มห่อ**\n` +
        `> 👮 ทำเอง: \`${d.kidnap.own}\`\n> 🤝 เพื่อนแท็ก: \`${d.kidnap.tagged}\`\n> ➕ รวม (ทำเอง + เพื่อนแท็ก): **${d.kidnap.total}** เคส\n\n` +
        `> 📋 รวมทุกประเภท: **${d.total}** เคส\n` +
        `> 🗓️ สัปดาห์นี้: \`${d.weekTotal}\` · เดือนนี้: \`${d.monthTotal}\`\n` +
        `> 🚫 เคสที่ยกเลิก (ไม่นับ): \`${d.cancelled}\`` +
        (lines.length ? `\n\n**เคสล่าสุด (${lines.length} จาก ${d.total})**\n${lines.join("\n")}` : "\n\n*ยังไม่มีเคส*")
    );
  if (embed.data.description.length > 4000) embed.setDescription(embed.data.description.slice(0, 3990) + "…");
  return interaction.update({ content: "", embeds: [embed], components: [findPersonMenu()] });
}

const ALL_PAGE_SIZE = 10;

/** หน้า "ยอดเคสทุกคน" (แอดมิน) แบ่งหน้าละ 15 คน เพื่อให้เห็นครบทุกคนโดยไม่ถูกตัดท้าย */
async function buildAllTotalsUi(page) {
  const { rows: allRows, totals } = await caseStats.allTotals();
  const rows = allRows.filter((r) => r.total > 0); // แบ่งหน้าเฉพาะคนที่มีเคส
  const zero = allRows.filter((r) => r.total === 0); // คนที่ยังไม่มีเคส รวมเป็นบรรทัดเดียวท้ายหน้าสุดท้าย
  const pages = Math.max(1, Math.ceil(rows.length / ALL_PAGE_SIZE));
  page = Math.min(Math.max(page, 0), pages - 1);
  const medals = ["🥇", "🥈", "🥉"];
  const lines = rows.slice(page * ALL_PAGE_SIZE, (page + 1) * ALL_PAGE_SIZE).map((r, i) => {
    const n = page * ALL_PAGE_SIZE + i;
    const rank = medals[n] || `**${n + 1}.**`;
    const kidnap = r.totalKidnap > 0 ? ` · 🚨 อุ้มห่อ ${r.totalKidnap}` : "";
    // บรรทัดแรก: ลำดับ + ยอดรวม + ชื่อ / บรรทัดรอง: รายละเอียด (สั้นพอไม่ตัดบรรทัด)
    return (
      `${rank} **${r.total}** เคส · <@${r.id}>\n` +
      `┗ ทำเอง ${r.own} · ช่วย ${r.total - r.own} · สัปดาห์ ${r.weekTotal} · เดือน ${r.monthTotal}${kidnap}`
    );
  });
  if (page === pages - 1 && zero.length > 0) {
    let mentions = "";
    let shown = 0;
    for (const r of zero) {
      const m = `<@${r.id}> `;
      if (mentions.length + m.length > 1200) break;
      mentions += m;
      shown += 1;
    }
    lines.push(`\n**ยังไม่มีเคส (${zero.length} คน):** ${mentions.trim()}${shown < zero.length ? ` … และอีก ${zero.length - shown} คน` : ""}`);
  }
  const head =
    `📋 **${totals.cases}** เคส (ไม่นับที่ยกเลิก ${totals.cancelled}) · 🚨 อุ้มห่อ **${totals.kidnap}**\n` +
    `👮 มีเคส **${totals.withCases}** คน · ยังไม่มีเคส **${totals.noCases}** คน`;
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("📊 ยอดเคสทุกคน")
    .setDescription(`${head}\n──────────────\n${lines.join("\n\n") || "ยังไม่มีข้อมูลเคส"}`)
    .setFooter({ text: `หน้า ${page + 1}/${pages} · ยอดต่อคน = ทำเอง + ช่วยเหลือ (นับทุกเคสที่คนนั้นอยู่)` });
  const components =
    pages > 1
      ? [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`case_allpg:${page - 1}`).setLabel("ก่อนหน้า").setEmoji("◀️").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
            new ButtonBuilder().setCustomId(`case_allpg:${page + 1}`).setLabel("ถัดไป").setEmoji("▶️").setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1)
          ),
        ]
      : [];
  return { embeds: [embed], components };
}

async function showAllTotals(interaction, page = 0) {
  if (!isAdmin(interaction)) {
    return interaction.reply({ embeds: [embeds.errorEmbed("ปุ่มนี้สำหรับแอดมินเท่านั้น")], flags: MessageFlags.Ephemeral });
  }
  if (interaction.isButton() && interaction.customId.startsWith("case_allpg:")) {
    return interaction.update(await buildAllTotalsUi(page));
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await interaction.editReply(await buildAllTotalsUi(page));
}

const REMOVE_PAGE_SIZE = 25;

/** หน้าลดผู้ช่วยเหลือ แบ่งหน้าละ 25 คน (ข้อจำกัดเมนูของ Discord) เพื่อให้ลดได้ครบแม้มีผู้ช่วยหลายสิบคน */
async function buildRemoveUi(c, caseMessageId, page) {
  const pages = Math.max(1, Math.ceil(c.participants.length / REMOVE_PAGE_SIZE));
  page = Math.min(Math.max(page, 0), pages - 1);
  const slice = c.participants.slice(page * REMOVE_PAGE_SIZE, (page + 1) * REMOVE_PAGE_SIZE);
  const options = [];
  for (const pid of slice) {
    const reg = await db.findMember(pid).catch(() => null);
    options.push({
      label: (reg ? `${reg.badgeNumber ? embeds.formatBadge(reg.badgeNumber) + " " : ""}${reg.gameName}` : pid).slice(0, 100),
      value: pid,
    });
  }
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`case_sel_remove:${caseMessageId}`)
    .setPlaceholder("เลือกคนที่จะลดออกจากผู้ช่วยเหลือ")
    .setMinValues(1)
    .setMaxValues(options.length)
    .addOptions(options);
  const rows = [new ActionRowBuilder().addComponents(menu)];
  if (pages > 1) {
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`case_rempg:${caseMessageId}:${page - 1}`).setLabel("ก่อนหน้า").setEmoji("◀️").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
        new ButtonBuilder().setCustomId(`case_rempg:${caseMessageId}:${page + 1}`).setLabel("ถัดไป").setEmoji("▶️").setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1)
      )
    );
  }
  return {
    content: `➖ **ลดผู้ช่วยเหลือ** ในเคส ${caseLabel(c)} — ทั้งหมด ${c.participants.length} คน (หน้า ${page + 1}/${pages})`,
    components: rows,
  };
}

async function handleButton(interaction) {
  const id = interaction.customId;
  if (id === "case_info") return showMyInfo(interaction);
  if (id === "case_rank") return showRanking(interaction);
  if (id === "case_all") return showAllTotals(interaction);
  if (id === "case_find") return showFindPerson(interaction);
  if (id.startsWith("case_allpg:")) return showAllTotals(interaction, parseInt(id.split(":")[1], 10) || 0);

  // ปุ่มที่อยู่ในข้อความชั่วคราว (ephemeral) แนบรหัสข้อความเคสไว้ใน customId
  if (id.startsWith("case_addtext:") || id.startsWith("case_rempg:")) {
    const [kind, caseMessageId, pageStr] = id.split(":");
    const target = await db.getCaseByMessage(caseMessageId);
    if (!target || target.status !== "active" || !canManage(interaction, target)) {
      return interaction.update({ content: "❌ ไม่พบเคสนี้ หรือไม่มีสิทธิ์จัดการ", components: [] });
    }
    if (kind === "case_rempg") {
      return interaction.update(await buildRemoveUi(target, caseMessageId, parseInt(pageStr, 10) || 0));
    }
    const modal = new ModalBuilder().setCustomId(`case_modal_addtext:${caseMessageId}`).setTitle("เพิ่มผู้ช่วยเหลือหลายคน");
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("people")
          .setLabel("แท็กคนที่จะเพิ่ม (กี่คนก็ได้) หรือพิมพ์ all")
          .setStyle(TextInputStyle.Paragraph)
          .setPlaceholder("@คน1 @คน2 @คน3 ...")
          .setMaxLength(4000)
          .setRequired(true)
      )
    );
    return interaction.showModal(modal);
  }

  const c = await db.getCaseByMessage(interaction.message.id);
  if (!c) {
    return interaction.reply({ embeds: [embeds.errorEmbed("ไม่พบข้อมูลคดีนี้ในระบบ")], flags: MessageFlags.Ephemeral });
  }
  if (!canManage(interaction, c)) {
    return interaction.reply({
      embeds: [embeds.errorEmbed("เฉพาะเจ้าของคดีหรือแอดมินเท่านั้นที่แก้ไข/ยกเลิกได้")],
      flags: MessageFlags.Ephemeral,
    });
  }

  if (id === "case_helper_add") {
    if (c.status !== "active") return;
    const menu = new UserSelectMenuBuilder()
      .setCustomId(`case_sel_add:${interaction.message.id}`)
      .setPlaceholder("เลือกคนที่จะเพิ่มเป็นผู้ช่วยเหลือ (เมนูละสูงสุด 25 คน)")
      .setMinValues(1)
      .setMaxValues(25);
    const textBtn = new ButtonBuilder()
      .setCustomId(`case_addtext:${interaction.message.id}`)
      .setLabel("พิมพ์แท็กหลายคน / all")
      .setEmoji("⌨️")
      .setStyle(ButtonStyle.Primary);
    return interaction.reply({
      content:
        `➕ **เพิ่มผู้ช่วยเหลือ** ในเคส ${caseLabel(c)} — ไม่จำกัดจำนวน (ปัจจุบัน ${c.participants.length} คน)\n` +
        `เลือกจากเมนู (เพิ่มกี่รอบก็ได้) หรือกดปุ่มด้านล่างเพื่อพิมพ์แท็กได้ครั้งละมากๆ / พิมพ์ \`all\` เพื่อเพิ่มทุกคนที่เข้าเวร\n` +
        c.caseType === KIDNAP_TYPE ? `คดีอุ้มห่อ: เพิ่มได้เฉพาะคนที่อยู่ใน **เวลาสตอรี่** (พิมพ์ \`all\` = ทุกคนที่อยู่ในสตอรี่)` : `เพิ่มได้เฉพาะคนที่มีชื่อในรายชื่อ`,
      components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(textBtn)],
      flags: MessageFlags.Ephemeral,
    });
  }

  if (id === "case_helper_remove") {
    if (c.status !== "active") return;
    if (c.participants.length === 0) {
      return interaction.reply({ embeds: [embeds.errorEmbed("เคสนี้ยังไม่มีผู้ช่วยเหลือให้ลดออก")], flags: MessageFlags.Ephemeral });
    }
    return interaction.reply({ ...(await buildRemoveUi(c, interaction.message.id, 0)), flags: MessageFlags.Ephemeral });
  }

  if (id === "case_cancel") {
    const modal = new ModalBuilder().setCustomId("case_modal_cancel").setTitle("ยกเลิกเคส");
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("reason").setLabel("เหตุผลที่ยกเลิก").setStyle(TextInputStyle.Paragraph).setMaxLength(300).setRequired(true)
      )
    );
    return interaction.showModal(modal);
  }

  if (id === "case_edit") {
    const modal = new ModalBuilder().setCustomId("case_modal_edit").setTitle("แก้ไขบันทึกคดี");
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("partners")
          .setLabel("ผู้ช่วยเหลือ (แท็ก / all / เดิม)")
          .setStyle(TextInputStyle.Paragraph)
          .setValue(c.participants.map((pid) => `<@${pid}>`).join(" "))
          .setRequired(false)
      )
    );
    return interaction.showModal(modal);
  }
}

/** เมนูเลือกคนจากปุ่ม เพิ่ม/ลด ผู้ช่วยเหลือ (customId = case_sel_add:<messageId> / case_sel_remove:<messageId>) */
async function handleSelect(interaction) {
  if (interaction.customId === "case_sel_find") return showPersonDetail(interaction);
  const [kind, caseMessageId] = interaction.customId.split(":");
  const c = await db.getCaseByMessage(caseMessageId);
  if (!c || c.status !== "active") {
    return interaction.update({ content: "❌ ไม่พบเคสนี้ หรือเคสถูกยกเลิกแล้ว", components: [] });
  }
  if (!canManage(interaction, c)) {
    return interaction.update({ content: "❌ เฉพาะเจ้าของคดีหรือแอดมินเท่านั้น", components: [] });
  }

  let summary;
  if (kind === "case_sel_add") {
    const added = [];
    const skippedUnregistered = [];
    const notInStory = [];
    const already = [];
    for (const pid of interaction.values) {
      if (pid === c.ownerId || c.participants.includes(pid)) { already.push(pid); continue; }
      if (c.caseType === KIDNAP_TYPE && !(await db.findOpenStory(pid))) { notInStory.push(pid); continue; }
      if (!(await db.findMember(pid))) { skippedUnregistered.push(pid); continue; }
      c.participants.push(pid);
      added.push(pid);
    }
    const lines = [];
    if (added.length) lines.push(`✅ เพิ่มแล้ว ${added.length} คน: ${added.map((x) => `<@${x}>`).join(" ")}`);
    if (already.length) lines.push(`ℹ️ อยู่ในเคสอยู่แล้ว/เป็นเจ้าของเคส: ${already.map((x) => `<@${x}>`).join(" ")}`);
    if (notInStory.length) lines.push(`❌ ไม่ได้อยู่ในเวลาสตอรี่ เพิ่มเข้าเคสอุ้มห่อไม่ได้: ${notInStory.map((x) => `<@${x}>`).join(" ")}`);
    if (skippedUnregistered.length) lines.push(`❌ ไม่อยู่ในรายชื่อ เพิ่มไม่ได้: ${skippedUnregistered.map((x) => `<@${x}>`).join(" ")}`);
    summary = lines.join("\n");
  } else {
    const removeSet = new Set(interaction.values);
    c.participants = c.participants.filter((p) => !removeSet.has(p));
    summary = `✅ ลดผู้ช่วยเหลือออก ${removeSet.size} คน: ${[...removeSet].map((x) => `<@${x}>`).join(" ")}`;
  }

  await db.updateCase(c.id, c);

  // อัปเดตข้อความเคสเดิมในห้อง (รูปเดิมยังอยู่ ไม่ต้องอัปโหลดใหม่)
  const info = await ownerInfo(interaction.guild, c);
  const caseMessage = await interaction.channel.messages.fetch(caseMessageId).catch(() => null);
  if (caseMessage) {
    await caseMessage.edit({
      embeds: [embeds.caseEmbed(c, { ...info, imageName: c.imageName })],
      components: [embeds.caseRow()],
      allowedMentions: { parse: [] },
    });
  }
  await interaction.update({ content: summary, components: [], allowedMentions: { parse: [] } });
}

/** เพิ่มผู้ช่วยเหลือจากข้อความที่พิมพ์ (แท็กหลายคน/all) ไม่จำกัดจำนวน */
async function handleAddText(interaction) {
  const caseMessageId = interaction.customId.split(":")[1];
  const c = await db.getCaseByMessage(caseMessageId);
  if (!c || c.status !== "active" || !canManage(interaction, c)) {
    return interaction.reply({ embeds: [embeds.errorEmbed("ไม่พบเคสนี้ หรือไม่มีสิทธิ์จัดการ")], flags: MessageFlags.Ephemeral });
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const parsed = await parseCaseText(interaction.fields.getTextInputValue("people"), c.ownerId, { story: c.caseType === KIDNAP_TYPE });
  const added = parsed.participants.filter((p) => !c.participants.includes(p));
  c.participants.push(...added);
  await db.updateCase(c.id, c);

  const info = await ownerInfo(interaction.guild, c);
  const caseMessage = await interaction.channel.messages.fetch(caseMessageId).catch(() => null);
  if (caseMessage) {
    await caseMessage.edit({
      embeds: [embeds.caseEmbed(c, { ...info, imageName: c.imageName })],
      components: [embeds.caseRow()],
      allowedMentions: { parse: [] },
    });
  }

  const lines = [`✅ เพิ่มแล้ว ${added.length} คน (ผู้ช่วยทั้งหมด ${c.participants.length} คน)`];
  const dup = parsed.participants.length - added.length;
  if (dup > 0) lines.push(`ℹ️ ข้าม ${dup} คนที่อยู่ในเคสอยู่แล้ว`);
  if (parsed.notInStory?.length > 0) {
    lines.push(`❌ ไม่ได้อยู่ในเวลาสตอรี่ เพิ่มเข้าเคสอุ้มห่อไม่ได้ ${parsed.notInStory.length} คน: ${parsed.notInStory.slice(0, 20).map((x) => `<@${x}>`).join(" ")}`);
  }
  if (parsed.unregistered.length > 0) {
    lines.push(`❌ ไม่อยู่ในรายชื่อ เพิ่มไม่ได้ ${parsed.unregistered.length} คน: ${parsed.unregistered.slice(0, 20).map((x) => `<@${x}>`).join(" ")}`);
  }
  await interaction.editReply({ content: lines.join("\n"), allowedMentions: { parse: [] } });
}

async function handleModalSubmit(interaction) {
  if (interaction.customId.startsWith("case_modal_addtext:")) return handleAddText(interaction);
  const c = await db.getCaseByMessage(interaction.message?.id);
  if (!c || c.status !== "active" || !canManage(interaction, c)) {
    return interaction.reply({ embeds: [embeds.errorEmbed("ไม่สามารถแก้ไขคดีนี้ได้")], flags: MessageFlags.Ephemeral });
  }
  const info = await ownerInfo(interaction.guild, c);

  if (interaction.customId === "case_modal_cancel") {
    c.status = "cancelled";
    c.cancelledBy = interaction.user.id;
    c.cancelledAt = new Date().toISOString();
    c.cancelReason = interaction.fields.getTextInputValue("reason").trim();
    await db.cancelCase(c.id, c.cancelledBy, c.cancelReason, c.cancelledAt);
    const cancelInfo = await ownerInfo(interaction.guild, c);
    return interaction.update({
      embeds: [embeds.caseEmbed(c, { ...cancelInfo, imageName: c.imageName })],
      components: [],
      allowedMentions: { parse: [] },
    });
  }

  const text = interaction.fields.getTextInputValue("partners");
  const parsed = await parseCaseText(text, c.ownerId, { story: c.caseType === KIDNAP_TYPE });
  if (parsed.notInStory?.length > 0) {
    // คนที่อยู่ในเคสเดิมอยู่แล้ว (แต่ออกจากสตอรี่ไปแล้ว) คงไว้ได้ ไม่ต้องเข้าสตอรี่ซ้ำ
    const keep = parsed.notInStory.filter((id) => c.participants.includes(id));
    parsed.participants.push(...keep);
    parsed.notInStory = parsed.notInStory.filter((id) => !c.participants.includes(id));
  }
  if (parsed.notInStory?.length > 0) {
    return interaction.reply({
      embeds: [embeds.errorEmbed(`เคสอุ้มห่อแท็กได้เฉพาะคนที่อยู่ในเวลาสตอรี่ — ไม่ได้อยู่ในสตอรี่: ${parsed.notInStory.map((id) => `<@${id}>`).join(" ")}`)],
      flags: MessageFlags.Ephemeral,
    });
  }
  if (parsed.unregistered.length > 0) {
    return interaction.reply({
      embeds: [embeds.errorEmbed(`มีคนที่ไม่อยู่ในรายชื่อ: ${parsed.unregistered.map((id) => `<@${id}>`).join(" ")}\nแท็กเฉพาะคนที่มีชื่อในรายชื่อเท่านั้น`)],
      flags: MessageFlags.Ephemeral,
    });
  }
  c.participants = parsed.participants;
  await db.updateCase(c.id, c);
  const info2 = await ownerInfo(interaction.guild, c);
  await interaction.update({
    embeds: [embeds.caseEmbed(c, { ...info2, imageName: c.imageName })],
    components: [embeds.caseRow()],
    allowedMentions: { parse: [] },
  });
}

module.exports = { chunkMentions, parseCaseText, handleMessage, handleButton, handleModalSubmit, handleSelect };
