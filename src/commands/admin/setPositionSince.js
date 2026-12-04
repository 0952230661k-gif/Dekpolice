const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const dayjs = require("dayjs");
const db = require("../../utils/db");
const time = require("../../utils/time");
const embeds = require("../../utils/embeds");
const promotion = require("../../utils/promotion");
const { isAdmin } = require("../../utils/permissions");

module.exports = {
  adminOnly: true,
  data: new SlashCommandBuilder()
    .setName("ตั้งวันที่ได้รับยศ")
    .setDescription("[แอดมิน] กำหนดวันที่สมาชิกได้รับตำแหน่งปัจจุบัน (ใช้นับเงื่อนไขสอบเลื่อนยศ)")
    .addUserOption((o) => o.setName("สมาชิก").setDescription("สมาชิกที่ต้องการตั้งวันที่").setRequired(true))
    .addStringOption((o) => o.setName("วันที่").setDescription("รูปแบบ YYYY-MM-DD เช่น 2026-11-20 (ค.ศ.)").setRequired(true)),

  async execute(interaction) {
    if (!isAdmin(interaction)) {
      return interaction.reply({ embeds: [embeds.errorEmbed("คำสั่งนี้ใช้ได้เฉพาะแอดมินเท่านั้น")], flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const user = interaction.options.getUser("สมาชิก");
    const dateStr = interaction.options.getString("วันที่").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !dayjs(dateStr, "YYYY-MM-DD", true).isValid()) {
      return interaction.editReply({ embeds: [embeds.errorEmbed("วันที่ไม่ถูกต้อง ใช้รูปแบบ YYYY-MM-DD (ค.ศ.) เช่น 2026-11-20")] });
    }
    const member = await db.findMember(user.id);
    if (!member) return interaction.editReply({ embeds: [embeds.errorEmbed("ไม่พบสมาชิกคนนี้ในระบบ")] });

    const iso = time.toTz(dateStr).startOf("day").toISOString();
    await db.setMemberPositionSince(user.id, iso);
    await promotion.refresh(interaction.client);
    await interaction.editReply({
      embeds: [embeds.successEmbed(`ตั้งวันที่ได้รับตำแหน่ง "${member.position}" ของ ${member.gameName} เป็น ${dateStr} แล้ว`)],
    });
  },
};
