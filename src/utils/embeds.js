const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const config = require("../../config.json");
const timeUtil = require("./time");

/** จัดรูปแบบ Steam Hex ที่คำนวณไว้แล้วตอนยื่นใบสมัคร ให้อยู่ในโค้ดบล็อก หรือข้อความแจ้งถ้ายังไม่มีค่า (เช่น ใบสมัครเก่าก่อนมีระบบนี้) */
function formatSteamHex(steamHex) {
  return steamHex ? `\`${steamHex}\`` : "ไม่พบ (ตรวจสอบลิงก์ Steam อีกครั้ง)";
}

// ---------- Helper: ชื่อแสดงผลของสมาชิก ----------
// เลขประจำตัวแสดงเป็นเลขล้วน ไม่มีวงเล็บ เช่น 2 (ชื่อเล่น: "2 [ยศ] ชื่อ")
function formatBadge(badgeNumber) {
  if (!badgeNumber) return "";
  const n = String(badgeNumber);
  // รหัสตัวเลขล้วน ไม่มีวงเล็บและไม่เติมศูนย์นำหน้า: 1, 2, 3 … (ข้อมูลเก่าที่เก็บเป็น 001 ก็แสดงเป็น 1)
  return /^\d+$/.test(n) ? String(parseInt(n, 10)) : n; // ตัวเลขล้วน ไม่มีวงเล็บ: 3 [รองผบ] ชื่อ
}

function memberDisplayName({ gameName, badgeNumber }) {
  return badgeNumber ? `${formatBadge(badgeNumber)} ${gameName}` : gameName;
}

// ---------- Helper: ชื่อเล่นในดิสคอร์ด รูปแบบ "[002] [ตำแหน่ง] ชื่อ" ----------
// ดิสคอร์ดจำกัด 32 ตัวอักษร ถ้ายาวเกินจะตัดที่ "ชื่อ" เท่านั้น เลขและตำแหน่งต้องอยู่ครบ
function memberNickname({ badgeNumber, position, gameName }) {
  const prefix = [badgeNumber ? formatBadge(badgeNumber) : null, position ? `[${position}]` : null].filter(Boolean).join(" ");
  const full = prefix ? `${prefix} ${gameName}` : String(gameName);
  if (full.length <= 32) return full;
  const room = 32 - (prefix ? prefix.length + 1 : 0);
  return prefix ? `${prefix} ${String(gameName).slice(0, Math.max(room, 1))}` : full.slice(0, 32);
}

function registerEmbed({ discordName, gameName, position, addedBy, badgeNumber }) {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("📋 เพิ่มสมาชิกสำเร็จ")
    .addFields(
      { name: "Discord", value: discordName, inline: true },
      { name: "ชื่อ", value: gameName, inline: true },
      { name: "ตำแหน่ง", value: position, inline: true },
      { name: "เลขประจำตัว", value: badgeNumber ? formatBadge(badgeNumber) : "-", inline: true }
    )
    .setTimestamp();

  if (addedBy) {
    embed.addFields({ name: "เพิ่มโดย", value: addedBy, inline: true });
  }

  return embed;
}

function checkInEmbed({ discordUser, gameName, position, time, via }) {
  const displayName = memberDisplayName({ gameName });
  const embed = new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle("🟢 เข้าเวร")
    .setDescription(
      discordUser
        ? `<@${discordUser.id}> **(${displayName})** ได้เข้าเวรแล้ว ✅`
        : `**${displayName}** ได้เข้าเวรแล้ว ✅`
    )
    .addFields(
      { name: "ชื่อ", value: gameName, inline: true },
      { name: "ตำแหน่ง", value: position || "-", inline: true },
      { name: "เวลา", value: time, inline: true }
    )
    .setTimestamp();

  if (discordUser) {
    embed.setAuthor({ name: discordUser.tag, iconURL: discordUser.displayAvatarURL() });
  }
  if (via) {
    embed.setFooter({ text: `ผ่าน: ${via}` });
  }

  return embed;
}

function checkOutEmbed({ discordUser, gameName, position, checkIn, checkOut, hours, via, pausedMs = 0 }) {
  const displayName = memberDisplayName({ gameName });
  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle("🔴 ออกเวร")
    .setDescription(
      discordUser
        ? `<@${discordUser.id}> **(${displayName})** ได้ออกเวรแล้ว 🏁`
        : `**${displayName}** ได้ออกเวรแล้ว 🏁`
    )
    .addFields(
      { name: "ชื่อ", value: gameName, inline: true },
      { name: "ตำแหน่ง", value: position || "-", inline: true },
      { name: "เวลาเข้า", value: checkIn, inline: true },
      { name: "เวลาออก", value: checkOut, inline: true },
      { name: "รวม", value: timeUtil.formatDurationThai(hours), inline: false }
    )
    .setTimestamp();

  if (pausedMs >= 1000) {
    embed.addFields({ name: "หักเวลา วอ.12 (ไม่อยู่หน้าจอ)", value: timeUtil.formatDurationThai(pausedMs / 3600000), inline: false });
  }

  if (discordUser) {
    embed.setAuthor({ name: discordUser.tag, iconURL: discordUser.displayAvatarURL() });
  }
  if (via) {
    embed.setFooter({ text: `ผ่าน: ${via}` });
  }

  return embed;
}

// ---------- Log แบบเรียบร้อย สำหรับส่งเข้าห้อง log (สไตล์เดียวกับแผงเข้าเวร) ----------

function checkInLogEmbed({ discordUser, gameName, position, time }) {
  const displayName = memberDisplayName({ gameName });
  const embed = new EmbedBuilder()
    .setColor(0x57f287)
    .setDescription(`🟢 **${displayName}** เข้าเวรแล้ว${discordUser ? ` — <@${discordUser.id}>` : ""}`)
    .addFields(
      { name: "ตำแหน่ง", value: position || "-", inline: true },
      { name: "เวลาเข้าเวร", value: time, inline: true }
    )
    .setFooter({ text: "POLICE DUTY SYSTEM • Duty System" })
    .setTimestamp();

  if (discordUser) embed.setThumbnail(discordUser.displayAvatarURL());

  return embed;
}

function checkOutLogEmbed({ discordUser, gameName, position, checkIn, checkOut, hours, pausedMs = 0 }) {
  const displayName = memberDisplayName({ gameName });
  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setDescription(`🔴 **${displayName}** ออกเวรแล้ว${discordUser ? ` — <@${discordUser.id}>` : ""}`)
    .addFields(
      { name: "ตำแหน่ง", value: position || "-", inline: true },
      { name: "เวลาเข้า", value: checkIn, inline: true },
      { name: "เวลาออก", value: checkOut, inline: true },
      { name: "รวมชั่วโมง", value: timeUtil.formatDurationThai(hours), inline: true }
    )
    .setFooter({ text: "POLICE DUTY SYSTEM • Duty System" })
    .setTimestamp();

  if (pausedMs >= 1000) {
    embed.addFields({ name: "หักเวลา วอ.12", value: timeUtil.formatDurationThai(pausedMs / 3600000), inline: true });
  }

  if (discordUser) embed.setThumbnail(discordUser.displayAvatarURL());

  return embed;
}

function hoursEmbed({ gameName, hoursToday, hoursWeek, hoursMonth, dutyCount }) {
  return new EmbedBuilder()
    .setColor(0xfee75c)
    .setTitle(`⏱️ ชั่วโมงเข้าเวรของ ${memberDisplayName({ gameName })}`)
    .addFields(
      { name: "วันนี้", value: timeUtil.formatDurationThai(hoursToday), inline: true },
      { name: "สัปดาห์นี้", value: timeUtil.formatDurationThai(hoursWeek), inline: true },
      { name: "เดือนนี้", value: timeUtil.formatDurationThai(hoursMonth), inline: true },
      { name: "จำนวนครั้งที่เข้าเวร", value: `${dutyCount} ครั้ง`, inline: false }
    )
    .setTimestamp();
}

function adminActionEmbed(title, description, fields = []) {
  return new EmbedBuilder()
    .setColor(0xeb459e)
    .setTitle(title)
    .setDescription(description)
    .addFields(fields)
    .setTimestamp();
}

// ---------- แผงเข้าเวร (ปุ่มเข้าเวร/ออกเวรแบบข้อความปักหมุด) ----------

function dutyPanelEmbeds(onDutyList = [], afkIds = [], offDutyToday = 0) {
  const afkSet = new Set(afkIds);
  const active = onDutyList.filter((d) => !afkSet.has(d.discordId));
  const away = onDutyList.filter((d) => afkSet.has(d.discordId));
  const mentionList = (list, emptyText) =>
    list.length > 0 ? list.map((d) => `> <@${d.discordId}>`).join("\n") : `-# ${emptyText}`;

  return [
    new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle("📋 บันทึกการทำงาน")
      .setDescription(
        `### 🟢 กำลังเข้าเวร · ${active.length} คน\n${mentionList(active, "ไม่มี")}\n` +
          `### 📻 วอ.12 — ไม่อยู่หน้าจอ · ${away.length} คน\n${mentionList(away, "ไม่มี")}\n` +
          `-# 📕 ออกเวรแล้ววันนี้ ${offDutyToday} คน · อัปเดตล่าสุด <t:${Math.floor(Date.now() / 1000)}:R>\n` +
          `-# วอ.12 = ไม่อยู่หน้าจอ (เวลาหยุดเดิน) · วอ.4 = กลับมาเข้าเวร (เวลาเดินต่อ) · \`all\` จะไม่แท็กคนที่อยู่ วอ.12`
      ),
  ];
}

function dutyPanelRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("duty_checkin").setLabel("เข้าเวร").setEmoji("🟢").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("duty_checkout").setLabel("ออกเวร").setEmoji("🔴").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("duty_afk").setLabel("วอ.12").setEmoji("📻").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("duty_back").setLabel("วอ.4").setEmoji("✅").setStyle(ButtonStyle.Primary),
    // ปุ่มสำหรับแอดมิน — คนที่ไม่มียศแอดมินกดแล้วจะได้ข้อความปฏิเสธ (เช็คใน adminPanelHandler)
    new ButtonBuilder().setCustomId("ap_cutduty").setLabel("แอดมิน").setEmoji("🛡️").setStyle(ButtonStyle.Danger)
  );
}

// ---------- บันทึกคดี ----------

function caseEmbed(c, { ownerName, ownerAvatarUrl, imageName, names = {} } = {}) {
  // ชื่อจากรายชื่อใช้เฉพาะบรรทัดบนสุด (author) ส่วนในกรอบใช้แท็กเหมือนเดิม
  const nm = (id) => `<@${id}>`;
  const cancelled = c.status === "cancelled";
  // ผู้ช่วยเหลือไม่จำกัดจำนวน แต่ description ของ embed จำกัด 4096 ตัวอักษร จึงตัดการแสดงผลที่ ~3000 ตัวอักษร
  // (ข้อมูลและสถิติยังนับครบทุกคน แค่ข้อความในเคสจะขึ้น "และอีก N คน")
  let partners = "*ไม่มี*";
  if (c.participants.length > 0) {
    const shown = [];
    let len = 0;
    for (const id of c.participants) {
      const piece = nm(id);
      if (len + piece.length + 3 > 3000) break;
      shown.push(piece);
      len += piece.length + 3;
    }
    partners = shown.join(" · ");
    if (shown.length < c.participants.length) partners += ` · … และอีก ${c.participants.length - shown.length} คน`;
  }

  let description =
    (c.caseType ? `🏷️ **ประเภทคดี: ${c.caseType}**\n` : "") +
    `👮 ${nm(c.ownerId)}\n` +
    `🤝 **ผู้ช่วยเหลือ · ${c.participants.length} คน**\n${partners}`;

  if (cancelled) {
    const unix = Math.floor(new Date(c.cancelledAt).getTime() / 1000);
    description +=
      `\n\n🚫 **ยกเลิกโดย** ${nm(c.cancelledBy)} เมื่อ <t:${unix}:f>\n` +
      `📝 **เหตุผล**\n> ${c.cancelReason || "-"}`;
  }

  const dateText = timeUtil.displayDate(c.createdAt);

  const embed = new EmbedBuilder()
    .setColor(cancelled ? 0xed4245 : c.caseType ? 0xfaa61a : 0x57f287)
    .setAuthor({ name: ownerName || "เจ้าหน้าที่" })
    .setDescription(description)
    .setFooter({ text: cancelled ? `${dateText} · เคสนี้ไม่ถูกนับแล้ว` : `คดีที่ #${c.id} · ${dateText}` });
  // ไม่มีชื่อคดีแล้ว: เคสใหม่ไม่มีหัวข้อ (เคสเก่าที่มีชื่อยังแสดงชื่อเดิม) เคสที่ยกเลิกขึ้นหัวข้อ "ยกเลิกแล้ว"
  const typeTitle = c.caseType ? `🚨 คดี${c.caseType}` : null;
  if (cancelled) embed.setTitle(`❌ ยกเลิกแล้ว${c.title ? ` · ${c.title}` : typeTitle ? ` · ${typeTitle}` : ""}`);
  else if (c.title) embed.setTitle(c.title);
  else if (typeTitle) embed.setTitle(typeTitle);
  if (ownerAvatarUrl) embed.setThumbnail(ownerAvatarUrl);
  if (imageName) embed.setImage(`attachment://${imageName}`);
  return embed;
}

function caseRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("case_helper_add").setLabel("เพิ่มผู้ช่วย").setEmoji("➕").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("case_helper_remove").setLabel("ลดผู้ช่วย").setEmoji("➖").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("case_edit").setLabel("แก้ไข").setEmoji("✏️").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("case_cancel").setLabel("ยกเลิกเคส").setEmoji("🚫").setStyle(ButtonStyle.Danger)
  );
}

// ---------- แผงระบบส่งเคส (Case Report) ----------

function casePanelEmbed(kind = "normal") {
  if (kind === "kidnap") {
    const k = new EmbedBuilder()
      .setColor(0xfaa61a)
      .setTitle("🚨 ระบบส่งเคสอุ้มห่อ | Kidnap Case")
      .setDescription(
        "ทำคดีอุ้มห่อเสร็จแล้ว **แนบรูปลงในห้องนี้ได้เลย**\nบอทจะบันทึกเป็น **คดีอุ้มห่อ** ให้อัตโนมัติ\n\n" +
          "> ต้องอยู่ใน **เวลาสตอรี่อุ้ม** (เข้าด้วย OTP ที่แอดมินเปิด) ถึงจะส่งได้\n" +
          "> ดึง **ทุกคนที่อยู่ในสตอรี่ตอนนั้น** เข้าเคสให้เอง และแท็กเรียกทุกคนทันที\n" +
          "> แท็กคนที่ไม่ได้อยู่ในสตอรี่ไม่ได้ · เวลาสตอรี่แยกจากเวรปกติ\n" +
          "> เคสปกติให้ส่งที่ห้องส่งเคสอีกห้องหนึ่ง"
      )
      .setFooter({ text: "ℹ️ ดูเวรกับเคสของตัวเอง · 🔒 ยอดเคสทุกคน · ค้นรายคน เฉพาะแอดมิน · casebot v1.2" });
    if (/^https?:\/\//i.test(String(config.caseBannerUrl || ""))) k.setImage(config.caseBannerUrl);
    return k;
  }
  const embed = new EmbedBuilder()
    .setColor(0x00b0f4)
    .setTitle("📋 ระบบส่งเคส | Case Report")
    .setDescription(
      "ทำคดีเสร็จแล้ว **แนบรูป แล้วแท็กคนที่มาช่วย** ลงในห้องได้เลย\nไม่ต้องเขียนชื่อคดี ไม่ต้องพิมพ์คำนำหน้าอะไรทั้งสิ้น\n" +
        "```\n@คนที่มาช่วย\n```\n" +
        "> ไม่มีคนช่วย แนบรูปอย่างเดียวได้เลย\n" +
        "> พิมพ์ `all` แทนการแท็ก = ทุกคนที่กำลังเข้าเวรอยู่\n" +
        "> พิมพ์ `เดิม` แทนการแท็ก = ใช้ทีมเดียวกับเคสล่าสุดที่คุณส่ง\n" +
        "> 🚨 **คดีอุ้มห่อ** ให้ส่งที่ห้องส่งเคสอุ้มห่อโดยเฉพาะ (บอทดึงคนเข้าเวรและแท็กให้เอง)"
    )
    .setFooter({ text: "ℹ️ ดูเวรกับเคสของตัวเอง · 🔒 ยอดเคสทุกคน · ค้นรายคน เฉพาะแอดมิน · casebot v1.1" });
  // แบนเนอร์ต้องเป็นลิงก์รูป http(s) เท่านั้น ถ้าใส่ผิด (เช่น ใส่เป็น ID ห้อง) จะข้ามไปแทนที่จะทำให้แผงพัง
  if (/^https?:\/\//i.test(String(config.caseBannerUrl || ""))) {
    embed.setImage(config.caseBannerUrl);
  } else if (config.caseBannerUrl) {
    console.warn("caseBannerUrl ใน config.json ไม่ใช่ลิงก์รูป (ต้องขึ้นต้นด้วย https://) จึงไม่แสดงแบนเนอร์");
  }
  return embed;
}

function casePanelRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("case_info").setLabel("ข้อมูลของฉัน").setEmoji("ℹ️").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("case_rank").setLabel("อันดับเคส").setEmoji("🏆").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("case_all").setLabel("ยอดเคสทุกคน").setEmoji("📊").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("case_find").setLabel("ค้นรายคน").setEmoji("🔍").setStyle(ButtonStyle.Secondary)
  );
}

/**
 * สรุปเคสประจำสัปดาห์ (ส่งห้องสรุปเคสทุกวันอาทิตย์ 23:59) — แยกเป็น 2 ชุด:
 *   1) เคสทั่วไป  2) เคสอุ้มห่อ
 * แต่ละชุดสรุปเฉพาะ "ยอดรวมต่อคน" = เคสที่ทำเอง + เคสที่ถูกแท็กร่วมทำ (ไม่แยกรายละเอียดทำเอง/ช่วย)
 * คืนอาร์เรย์ embed (แบ่งหน้าเมื่อคนเยอะ เพราะ description จำกัด 4096 ตัวอักษร)
 * summary มาจาก caseStats.weekSummary, rangeText = ช่วงวันที่ภาษาไทย
 */
function weeklyCaseSummaryEmbeds(summary, rangeText) {
  const { general, kidnap, totals } = summary;
  const medals = ["🥇", "🥈", "🥉"];

  const build = ({ title, color, head, list, empty, footer }) => {
    const lines = list.map((r, i) => `${medals[i] || `**${i + 1}.**`} <@${r.id}> — รวม \`${r.total}\` เคส`);
    const pages = [];
    let cur = [];
    let len = 0;
    for (const line of lines) {
      if (len + line.length + 1 > 3500 && cur.length > 0) {
        pages.push(cur);
        cur = [];
        len = 0;
      }
      cur.push(line);
      len += line.length + 1;
    }
    if (cur.length > 0) pages.push(cur);
    if (pages.length === 0) pages.push([]);
    return pages.map((page, i) => {
      const body = page.length > 0 ? page.join("\n") : empty;
      return new EmbedBuilder()
        .setColor(color)
        .setTitle(i === 0 ? title : `${title} (ต่อ ${i + 1}/${pages.length})`)
        .setDescription(i === 0 ? `${head}\n\n🏆 **อันดับ**\n${body}` : body)
        .setFooter({ text: `${footer}${pages.length > 1 ? ` · หน้า ${i + 1}/${pages.length}` : ""}` });
    });
  };

  const generalEmbeds = build({
    title: "📋 สรุปเคสทั่วไปประจำสัปดาห์",
    color: 0xfee75c,
    head:
      `**ช่วงสัปดาห์ ${rangeText}**\n` +
      `> 📋 เคสทั่วไป: \`${totals.generalCases}\` เคส\n` +
      `> 🚫 เคสที่ยกเลิก (ไม่นับ): \`${totals.cancelled}\` เคส\n` +
      `> 👮 เจ้าหน้าที่ที่มีเคส: \`${totals.generalPeople}\` คน\n` +
      `-# ยอดรวมต่อคน = เคสที่ทำเอง + เคสที่ถูกแท็กร่วมทำ`,
    list: general,
    empty: "*ไม่มีเคสทั่วไปในสัปดาห์นี้*",
    footer: "ตัดรอบทุกวันอาทิตย์ 23:59 น. (เวลาไทย)",
  });
  const kidnapEmbeds = build({
    title: "🚨 สรุปเคสอุ้มห่อประจำสัปดาห์",
    color: 0xfaa61a,
    head:
      `**ช่วงสัปดาห์ ${rangeText}**\n` +
      `> 🚨 เคสอุ้มห่อ: \`${totals.kidnapCases}\` เคส\n` +
      `> 👮 เจ้าหน้าที่ที่เข้าเคสอุ้มห่อ: \`${totals.kidnapPeople}\` คน\n` +
      `-# ยอดรวมต่อคน = เคสที่ทำเอง + เคสที่ถูกแท็กร่วมทำ`,
    list: kidnap,
    empty: "*ไม่มีเคสอุ้มห่อในสัปดาห์นี้*",
    footer: "ตัดรอบทุกวันอาทิตย์ 23:59 น. (เวลาไทย)",
  });
  return [...generalEmbeds, ...kidnapEmbeds];
}

/** หน้า "ข้อมูลการทำงาน" ของตัวเอง (ส่งแบบเห็นคนเดียว) */
function workInfoEmbed({ badgeNumber, displayName, avatarUrl, statusText, tenureDays, hours, cases, detail, promo, fmt }) {
  const embed = new EmbedBuilder()
    .setColor(0x00b0f4)
    .setTitle("ℹ️ ข้อมูลการทำงาน")
    .setDescription(
      `**สรุปข้อมูลของ ${displayName} ในปัจจุบัน**\n` +
        `> สถานะ: ${statusText}\n> อายุงาน: \`${tenureDays}\` วัน\n\n` +
        `🕐 **เวลาการทำงาน**\n` +
        `> วันนี้: \`${fmt(hours.hoursToday)}\`\n> สัปดาห์นี้: \`${fmt(hours.hoursWeek)}\`\n> สะสมเดือนนี้: \`${fmt(hours.hoursMonth)}\`\n\n` +
        `🏆 **เคสสัปดาห์นี้**\n` +
        `> ทำเอง: \`${cases.weekOwn}\` เคส\n> ช่วยเหลือ: \`${cases.weekHelped}\` เคส\n> รวม: \`${cases.weekTotal}\` เคส\n\n` +
        `📋 **เคสทั่วไป (สะสมทั้งหมด)**\n` +
        `> ทำเอง: \`${detail.general.own}\` · เพื่อนแท็ก: \`${detail.general.tagged}\`\n> รวม (ทำเอง + เพื่อนแท็ก): \`${detail.general.total}\` เคส\n\n` +
        `🚨 **คดีอุ้มห่อ (สะสมทั้งหมด)**\n` +
        `> ทำเอง: \`${detail.kidnap.own}\` · เพื่อนแท็ก: \`${detail.kidnap.tagged}\`\n> รวม (ทำเอง + เพื่อนแท็ก): \`${detail.kidnap.total}\` เคส\n\n` +
        `📈 **เดือนนี้:** \`${cases.monthTotal}\` เคส · **สัปดาห์นี้อุ้มห่อ:** \`${cases.weekKidnap || 0}\` เคส` +
        (promo ? `\n\n${promo}` : "")
    )
    .setFooter({
      text: `รอบสัปดาห์ตัดคืนวันอาทิตย์ 23:59 น. · เวรที่ยังเปิดนับถึงเดี๋ยวนี้ · ดึงข้อมูลเมื่อ ${timeUtil.now().format("HH:mm")}`,
    });
  if (avatarUrl) embed.setThumbnail(avatarUrl);
  return embed;
}

// ---------- ห้องรายชื่อ (รายชื่อสมาชิกแยกตามตำแหน่ง) ----------

const ROSTER_DIVIDER = "> ══════════════════════";
const ROSTER_CHUNK_LIMIT = 3800; // เผื่อพื้นที่ไว้ไม่ให้ชนลิมิต 4096 ตัวอักษรของ embed description

function rosterEmbeds(members, positions, title, updatedAtText) {
  const grouped = new Map(positions.map((pos) => [pos, []]));
  const others = [];

  for (const m of members) {
    const displayName = memberDisplayName(m);
    if (grouped.has(m.position)) {
      grouped.get(m.position).push(displayName);
    } else {
      others.push(displayName);
    }
  }

  // สร้างเป็นรายบรรทัด (ไม่ใช่รายท่อน) เพื่อให้แบ่ง chunk ได้แม้แต่ตำแหน่งเดียวจะมีคนเยอะมากจนเกินลิมิตของ 1 embed
  const lines = [];
  for (const pos of positions) {
    lines.push(`## ${pos}`);
    const names = grouped.get(pos);
    if (names.length === 0) {
      lines.push("`-`");
    } else {
      names.forEach((n) => lines.push(`\`${n}\``));
    }
  }
  if (others.length > 0) {
    lines.push("## อื่นๆ");
    others.forEach((n) => lines.push(`\`${n}\``));
  }

  const header = `# ${title}\n${ROSTER_DIVIDER}`;
  const footer = `${ROSTER_DIVIDER}\n> อัปเดตล่าสุด : ${updatedAtText} | จำนวนทั้งหมด ${members.length} คน`;

  // แบ่งเป็นหลาย embed ถ้าเนื้อหายาวเกินไป (รองรับได้สูงสุด 10 embeds ต่อข้อความ)
  const chunks = [];
  let current = header;

  for (const line of lines) {
    const candidate = `${current}\n${line}`;
    if (candidate.length > ROSTER_CHUNK_LIMIT) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }
  chunks.push(current);

  // เติมบรรทัดอัปเดตล่าสุดต่อท้าย embed สุดท้าย (แยก embed ใหม่ถ้าไม่พอที่)
  const lastIndex = chunks.length - 1;
  if (chunks[lastIndex].length + footer.length + 1 <= ROSTER_CHUNK_LIMIT) {
    chunks[lastIndex] += `\n${footer}`;
  } else {
    chunks.push(footer);
  }

  return chunks
    .slice(0, 10) // Discord จำกัดสูงสุด 10 embeds ต่อข้อความ
    .map((desc) => new EmbedBuilder().setColor(0x5865f2).setDescription(desc));
}

function errorEmbed(message) {
  return new EmbedBuilder().setColor(0xed4245).setDescription(`❌ ${message}`);
}

function successEmbed(message) {
  return new EmbedBuilder().setColor(0x57f287).setDescription(`✅ ${message}`);
}

// ---------- ระบบใบสมัคร (สมัครเข้าหน่วยงานผ่านปุ่ม + ห้องผู้อนุมัติ) ----------

function applicationMenuEmbed(departments) {
  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("📝 ใบสมัครเข้าหน่วยงาน")
    .setDescription(
      `กดปุ่มด้านล่างเพื่อเลือกหน่วยงานที่ต้องการสมัคร แล้วกรอกแบบฟอร์มใบสมัคร\n\nหน่วยงานที่เปิดรับ: ${departments
        .map((d) => `\`${d}\``)
        .join(" ")}`
    )
    .setFooter({ text: "POLICE DUTY SYSTEM • Application" })
    .setTimestamp();
}

function applicationMenuRow(departments) {
  const row = new ActionRowBuilder();
  for (const dept of departments.slice(0, 5)) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`form_apply_${dept}`)
        .setLabel(`สมัคร ${dept}`)
        .setEmoji("📝")
        .setStyle(ButtonStyle.Primary)
    );
  }
  return row;
}

function applicationReviewEmbed(app, reviewerTag) {
  const isPending = app.status === "รอตรวจสอบ";
  const approved = app.status === "อนุมัติ";

  const embed = new EmbedBuilder()
    .setColor(isPending ? 0xfee75c : approved ? 0x57f287 : 0xed4245)
    .setTitle(isPending ? "📥 ใบสมัครใหม่ — รอตรวจสอบ" : approved ? "✅ ใบสมัคร — อนุมัติแล้ว" : "❌ ใบสมัคร — ปฏิเสธแล้ว")
    .setDescription(`<@${app.discordId}> ส่งใบสมัครเข้าหน่วยงาน **${app.department}**`)
    .addFields(
      { name: "ชื่อ", value: app.gameName, inline: true },
      { name: "อายุ", value: app.age || "-", inline: true },
      { name: "เบอร์ในเมือง", value: app.phone || "-", inline: true },
      { name: "ชื่อผู้คุมสอบ", value: app.examinerName || "-", inline: true },
      { name: "ลิงค์ Steam", value: app.steamLink || "-", inline: true },
      { name: "Steam Hex", value: formatSteamHex(app.steamHex), inline: true },
      { name: "Discord", value: app.discordId, inline: true }
    )
    .setFooter({ text: `Application #${app.id}` })
    .setTimestamp();

  if (!isPending && reviewerTag) {
    embed.addFields({ name: approved ? "อนุมัติโดย" : "ปฏิเสธโดย", value: reviewerTag, inline: false });
  }

  return embed;
}

function applicationReviewRow(id, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`form_approve_${id}`)
      .setLabel("อนุมัติ")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`form_reject_${id}`)
      .setLabel("ปฏิเสธ")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled)
  );
}

function applicationResultEmbed(app, guildId) {
  const approved = app.status === "อนุมัติ";

  let description;
  if (approved) {
    description = `ยินดีต้อนรับเข้าสู่หน่วยงาน **${app.department}**!`;
  } else {
    description = `ใบสมัครเข้าหน่วยงาน **${app.department}** ของคุณถูกปฏิเสธ ติดต่อแอดมินหากมีข้อสงสัย`;
  }

  return new EmbedBuilder()
    .setColor(approved ? 0x57f287 : 0xed4245)
    .setTitle(approved ? "✅ ใบสมัครของคุณได้รับการอนุมัติ" : "❌ ใบสมัครของคุณถูกปฏิเสธ")
    .setDescription(description)
    .setFooter({ text: `Application #${app.id}` })
    .setTimestamp();
}

module.exports = {
  formatBadge,
  memberDisplayName,
  memberNickname,
  registerEmbed,
  checkInEmbed,
  checkOutEmbed,
  checkInLogEmbed,
  checkOutLogEmbed,
  hoursEmbed,
  adminActionEmbed,
  errorEmbed,
  successEmbed,
  dutyPanelEmbeds,
  dutyPanelRow,
  caseEmbed,
  weeklyCaseSummaryEmbeds,
  caseRow,
  casePanelEmbed,
  casePanelRow,
  workInfoEmbed,
  rosterEmbeds,
  applicationMenuEmbed,
  applicationMenuRow,
  applicationReviewEmbed,
  applicationReviewRow,
  applicationResultEmbed,
};
