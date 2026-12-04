const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const db = require("../utils/db");
const embeds = require("../utils/embeds");
const promotion = require("../utils/promotion");
const { isAdmin } = require("../utils/permissions");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("เช็คเลื่อนยศ")
    .setDescription("ดูความคืบหน้าเงื่อนไขสอบเลื่อนยศ (แอดมินเลือกดูของคนอื่นได้)")
    .addUserOption((o) =>
      o.setName("สมาชิก").setDescription("[แอดมิน] เลือกคนที่ต้องการเช็ค (ไม่ใส่ = เช็คของตัวเอง)").setRequired(false)
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const target = interaction.options.getUser("สมาชิก");
    if (target && target.id !== interaction.user.id && !isAdmin(interaction)) {
      return interaction.editReply({ embeds: [embeds.errorEmbed("การเช็คของคนอื่นใช้ได้เฉพาะแอดมินเท่านั้น")] });
    }
    const user = target || interaction.user;
    const self = user.id === interaction.user.id;

    const member = await db.findMember(user.id);
    if (!member) {
      return interaction.editReply({
        embeds: [embeds.errorEmbed(self ? "คุณยังไม่ได้เป็นสมาชิกในระบบ" : "ไม่พบสมาชิกคนนี้ในระบบ")],
      });
    }
    const items = await promotion.evaluateOne(member);
    if (items.length === 0) {
      return interaction.editReply({
        embeds: [embeds.errorEmbed(`ตำแหน่ง "${member.position}" ${self ? "" : `ของ ${member.gameName} `}ยังไม่มีเงื่อนไขสอบเลื่อนยศในระบบ`)],
      });
    }
    await interaction.editReply({ embeds: promotion.progressEmbeds(member, items) });
  },
};
