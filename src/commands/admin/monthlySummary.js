const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const embeds = require("../../utils/embeds");
const { isAdmin } = require("../../utils/permissions");
const monthlyReport = require("../../utils/monthlyReport");

module.exports = {
  adminOnly: true,
  data: new SlashCommandBuilder()
    .setName("สรุปเดือน")
    .setDescription("[แอดมิน] สรุปชั่วโมงเวรรายเดือน แยกรายสัปดาห์ (ชื่อ / Discord ID / Steam Hex) พร้อมไฟล์ Excel")
    .addStringOption((opt) =>
      opt.setName("เดือน").setDescription("รูปแบบ ปปปป-ดด เช่น 2026-12 (เว้นว่าง = เดือนนี้)").setRequired(false)
    ),

  async execute(interaction) {
    if (!isAdmin(interaction)) {
      return interaction.reply({
        embeds: [embeds.errorEmbed("คำสั่งนี้ใช้ได้เฉพาะแอดมินเท่านั้น")],
        flags: MessageFlags.Ephemeral,
      });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await monthlyReport.replyToAdmin(interaction, interaction.options.getString("เดือน"));
  },
};
