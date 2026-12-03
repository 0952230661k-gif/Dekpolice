const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  EmbedBuilder,
  MessageFlags,
} = require("discord.js");
const db = require("../utils/db");
const embeds = require("../utils/embeds");
const steamId = require("../utils/steamId");
const { sendLog } = require("../utils/permissions");

/**
 * แผง Steam สำหรับแอดมิน (เรียกจากปุ่ม 🎮 รายชื่อ Steam ในแผงแอดมิน — ปุ่มทั้งหมดผ่านการเช็คสิทธิ์แอดมินใน adminPanelHandler แล้ว)
 *  - ดูรายชื่อสมาชิก + ลิงก์ Steam + Steam Hex (แบ่งหน้า, กรองเฉพาะคนที่ยังขาดได้)
 *  - เพิ่มลิงก์ Steam ให้คนที่ยังขาด: เลือกคน → วางลิงก์ → บอทแปลงเป็น Steam Hex แล้วบันทึกลงรายชื่อ
 * ทุกข้อความตอบแบบเห็นคนเดียว (ephemeral)
 */

const PAGE_SIZE = 8;
const SELECT_PAGE = 25;

const badgeNum = (m) => (/^\d+$/.test(String(m.badgeNumber || "")) ? parseInt(m.badgeNumber, 10) : Number.MAX_SAFE_INTEGER);
const labelOf = (m) =>
  `${m.badgeNumber ? embeds.formatBadge(m.badgeNumber) + " " : ""}${m.position ? `[${m.position}] ` : ""}${m.gameName}`;
const isMissing = (m) => !m.steamHex;

async function loadMembers() {
  const members = await db.getAllMembers();
  return members.sort((a, b) => badgeNum(a) - badgeNum(b) || String(a.gameName).localeCompare(String(b.gameName), "th"));
}

// ---------- รายชื่อ ----------

async function listView(filter, page) {
  const all = await loadMembers();
  const missingCount = all.filter(isMissing).length;
  const list = filter === "missing" ? all.filter(isMissing) : all;
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const slice = list.slice(p * PAGE_SIZE, p * PAGE_SIZE + PAGE_SIZE);

  const body = slice.length
    ? slice
        .map(
          (m) =>
            `**${labelOf(m)}** <@${m.discordId}>\n` +
            `🆔 \`${m.discordId}\`\n` +
            `🔗 ${m.steamLink || "⚠️ ยังไม่มีลิงก์"}\n` +
            `🎮 ${m.steamHex ? `\`${m.steamHex}\`` : "⚠️ ยังไม่มี Steam Hex"}`
        )
        .join("\n\n")
    : filter === "missing"
      ? "✅ ทุกคนมีลิงก์ Steam ครบแล้ว"
      : "ยังไม่มีสมาชิกในระบบ";

  const embed = new EmbedBuilder()
    .setColor(missingCount > 0 ? 0xfaa61a : 0x57f287)
    .setTitle(`🎮 รายชื่อ Steam${filter === "missing" ? " · เฉพาะคนที่ยังขาด" : ""} · ${list.length} คน`)
    .setDescription(`✅ มีครบ **${all.length - missingCount}** คน · ⚠️ ยังขาด **${missingCount}** คน\n\n${body}`.slice(0, 4000))
    .setFooter({ text: `หน้า ${p + 1}/${pages} · POLICE DUTY SYSTEM • Admin Panel` });

  const nav = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ap_steamlist:${filter}:${p - 1}`).setLabel("ก่อนหน้า").setEmoji("◀️").setStyle(ButtonStyle.Secondary).setDisabled(p <= 0),
    new ButtonBuilder().setCustomId(`ap_steamlist:${filter}:${p + 1}`).setLabel("ถัดไป").setEmoji("▶️").setStyle(ButtonStyle.Secondary).setDisabled(p >= pages - 1),
    new ButtonBuilder()
      .setCustomId(filter === "missing" ? "ap_steamlist:all:0" : "ap_steamlist:missing:0")
      .setLabel(filter === "missing" ? "ดูทั้งหมด" : "เฉพาะคนที่ยังขาด")
      .setEmoji(filter === "missing" ? "📋" : "⚠️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("ap_steamadd:0").setLabel("เพิ่มลิงก์ Steam").setEmoji("➕").setStyle(ButtonStyle.Success).setDisabled(missingCount === 0)
  );
  return { embeds: [embed], components: [nav] };
}

// ---------- เลือกคนที่ยังขาด ----------

async function addView(page) {
  const missing = (await loadMembers()).filter(isMissing);
  const pages = Math.max(1, Math.ceil(missing.length / SELECT_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const slice = missing.slice(p * SELECT_PAGE, p * SELECT_PAGE + SELECT_PAGE);

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("➕ เพิ่มลิงก์ Steam")
    .setDescription(
      missing.length === 0
        ? "✅ ทุกคนมีลิงก์ Steam ครบแล้ว"
        : `เลือกสมาชิกที่ยังไม่มีลิงก์ Steam (ขาดอยู่ **${missing.length}** คน)\nรับลิงก์ \`/profiles/…\`, \`/id/ชื่อ\` หรือเลข SteamID64 17 หลัก`
    )
    .setFooter({ text: `หน้า ${p + 1}/${pages}` });

  const components = [];
  if (slice.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("ap_select_steampick")
          .setPlaceholder("เลือกสมาชิก")
          .addOptions(slice.map((m) => ({ label: labelOf(m).slice(0, 100), description: `ID ${m.discordId}`, value: m.discordId })))
      )
    );
  }
  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ap_steamadd:${p - 1}`).setLabel("ก่อนหน้า").setEmoji("◀️").setStyle(ButtonStyle.Secondary).setDisabled(p <= 0),
      new ButtonBuilder().setCustomId(`ap_steamadd:${p + 1}`).setLabel("ถัดไป").setEmoji("▶️").setStyle(ButtonStyle.Secondary).setDisabled(p >= pages - 1),
      new ButtonBuilder().setCustomId("ap_steamlist:all:0").setLabel("กลับรายชื่อ").setEmoji("📋").setStyle(ButtonStyle.Secondary)
    )
  );
  return { embeds: [embed], components };
}

// ---------- handlers ----------

async function handleButton(interaction) {
  const id = interaction.customId;
  if (id === "ap_steamopen") {
    return interaction.reply({ ...(await listView("all", 0)), flags: MessageFlags.Ephemeral });
  }
  if (id.startsWith("ap_steamlist:")) {
    const [, filter, page] = id.split(":");
    return interaction.update(await listView(filter === "missing" ? "missing" : "all", Number(page) || 0));
  }
  if (id.startsWith("ap_steamadd:")) {
    return interaction.update(await addView(Number(id.split(":")[1]) || 0));
  }
}

async function handleSelect(interaction) {
  const discordId = interaction.values[0];
  const member = await db.findMember(discordId);
  if (!member) {
    return interaction.update({ embeds: [embeds.errorEmbed("ไม่พบสมาชิกคนนี้ในรายชื่อแล้ว")], components: [] });
  }
  const modal = new ModalBuilder().setCustomId(`ap_modal_steam:${discordId}`).setTitle(`Steam ของ ${labelOf(member)}`.slice(0, 45));
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId("steamLink")
        .setLabel("ลิงค์ Steam หรือ SteamID64")
        .setPlaceholder("https://steamcommunity.com/profiles/7656119…")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
    )
  );
  return interaction.showModal(modal);
}

async function handleModalSubmit(interaction, discordId) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const member = await db.findMember(discordId);
  if (!member) return interaction.editReply({ embeds: [embeds.errorEmbed("ไม่พบสมาชิกคนนี้ในรายชื่อแล้ว")] });

  const input = interaction.fields.getTextInputValue("steamLink").trim();
  const resolved = await steamId.resolveSteamId64(input);
  if (!resolved.ok) {
    return interaction.editReply({ embeds: [embeds.errorEmbed(`บันทึกไม่สำเร็จ: ${resolved.reason}`)] });
  }
  const hex = steamId.steamId64ToHex(resolved.steamId64);
  const link = /^https?:\/\//i.test(input) ? input : `https://steamcommunity.com/profiles/${resolved.steamId64}/`;

  // กันลิงก์ซ้ำกับคนอื่น (Steam Hex ซ้ำ = น่าจะวางผิดคน)
  const dup = (await db.getAllMembers()).find((m) => m.steamHex === hex && m.discordId !== discordId);
  if (dup) {
    return interaction.editReply({
      embeds: [embeds.errorEmbed(`Steam Hex นี้ (\`${hex}\`) มีของ **${labelOf(dup)}** อยู่แล้ว — ตรวจสอบว่าวางลิงก์ถูกคนไหม`)],
    });
  }

  await db.setMemberSteam(discordId, link, hex);
  const left = (await db.getAllMembers()).filter(isMissing).length;

  await interaction.editReply({
    embeds: [
      new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`✅ บันทึก Steam ให้ ${labelOf(member)} แล้ว`)
        .setDescription(`🔗 ${link}\n🎮 \`${hex}\`\n\n-# ที่เหลือยังขาดอีก ${left} คน — กด 🎮 รายชื่อ Steam ในแผงแอดมินเพื่อดูต่อ`),
    ],
  });
  await sendLog(
    interaction.client,
    "แอดมิน",
    embeds.adminActionEmbed("🎮 เพิ่มลิงก์ Steam", `<@${interaction.user.id}> เพิ่ม Steam ให้ <@${discordId}> (${labelOf(member)})`, [
      { name: "Steam Hex", value: `\`${hex}\``, inline: true },
    ])
  );
}

module.exports = { handleButton, handleSelect, handleModalSubmit, listView, addView };
