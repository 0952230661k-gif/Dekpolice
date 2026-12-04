const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const db = require("../utils/db");
const embeds = require("../utils/embeds");
const promotion = require("../utils/promotion");

module.exports = {
  data: new SlashCommandBuilder().setName("เช็คเลื่อนยศ").setDescription("ดูความคืบหน้าเงื่อนไขสอบเลื่อนยศของตัวเอง"),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const member = await db.findMember(interaction.user.id);
    if (!member) {
      return interaction.editReply({ embeds: [embeds.errorEmbed("คุณยังไม่ได้เป็นสมาชิกในระบบ")] });
    }
    const items = await promotion.evaluateOne(member);
    if (items.length === 0) {
      return interaction.editReply({
        embeds: [embeds.errorEmbed(`ตำแหน่ง "${member.position}" ยังไม่มีเงื่อนไขสอบเลื่อนยศในระบบ`)],
      });
    }
    await interaction.editReply({ embeds: promotion.progressEmbeds(member, items) });
  },
};
