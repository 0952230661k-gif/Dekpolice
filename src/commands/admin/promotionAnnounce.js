const { SlashCommandBuilder, ChannelType, MessageFlags } = require("discord.js");
const embeds = require("../../utils/embeds");
const promotion = require("../../utils/promotion");
const { isAdmin } = require("../../utils/permissions");
const config = require("../../../config.json");

module.exports = {
  adminOnly: true,
  data: new SlashCommandBuilder()
    .setName("ประกาศสอบเลื่อนยศ")
    .setDescription("[แอดมิน] โพสต์ประกาศรายชื่อผู้มีสิทธิ์สอบเลื่อนยศ (อัปเดตสดอัตโนมัติ + แท็กยศ)")
    .addChannelOption((opt) =>
      opt
        .setName("ห้อง")
        .setDescription("ห้องที่จะประกาศ (ค่าเริ่มต้น: promotionChannelId ใน config หรือห้องนี้)")
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(false)
    ),

  async execute(interaction) {
    if (!isAdmin(interaction)) {
      return interaction.reply({
        embeds: [embeds.errorEmbed("คำสั่งนี้ใช้ได้เฉพาะแอดมินเท่านั้น")],
        flags: MessageFlags.Ephemeral,
      });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let channel = interaction.options.getChannel("ห้อง");
    if (!channel) {
      const id = config.promotionChannelId;
      if (id && !String(id).startsWith("ใส่_")) channel = await interaction.client.channels.fetch(id).catch(() => null);
    }
    channel = channel || interaction.channel;

    try {
      const { evaluated } = await promotion.postAnnouncement(channel);
      const summary = evaluated.map((e) => `• ${e.stage.title}: ผ่านเกณฑ์ ${e.eligible.length} คน (กำลังสะสม ${e.pending.length} คน)`).join("\n");
      await interaction.editReply({
        embeds: [
          embeds.successEmbed(
            `โพสต์ประกาศใน <#${channel.id}> แล้ว — จะอัปเดตเองทุก ${config.promotionRefreshMinutes || 30} นาที และแจ้งใหม่เมื่อมีคนผ่านเกณฑ์เพิ่ม\n${summary}`
          ),
        ],
      });
    } catch (err) {
      console.error("โพสต์ประกาศสอบเลื่อนยศไม่สำเร็จ:", err);
      await interaction.editReply({ embeds: [embeds.errorEmbed(`โพสต์ไม่สำเร็จ: ${err.message || "ไม่ทราบสาเหตุ"}`)] });
    }
  },
};
