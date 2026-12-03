const { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, MessageFlags } = require("discord.js");
const db = require("../utils/db");
const time = require("../utils/time");
const embeds = require("../utils/embeds");
const steamId = require("../utils/steamId");
const config = require("../../config.json");
const { isAdmin, sendLog } = require("../utils/permissions");
const { setNickname, assignRoles, rolesForNewMember } = require("../utils/discordSync");

/** จัดรูปแบบ Steam Hex ที่คำนวณ/เก็บไว้แล้วให้อยู่ในโค้ดบล็อก หรือข้อความแจ้งถ้ายังไม่มีค่า */
function formatSteamHex(steamHex) {
  return steamHex ? `\`${steamHex}\`` : "ไม่พบ (ตรวจสอบลิงก์ Steam อีกครั้ง)";
}

function applicationModal(department) {
  const modal = new ModalBuilder()
    .setCustomId(`form_modal_${department}`)
    .setTitle(`ใบสมัคร ${department}`.slice(0, 45));

  const nameInput = new TextInputBuilder()
    .setCustomId("name")
    .setLabel("ชื่อ")
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  const ageInput = new TextInputBuilder()
    .setCustomId("age")
    .setLabel("อายุ")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(3)
    .setRequired(true);

  const phoneInput = new TextInputBuilder()
    .setCustomId("phone")
    .setLabel("เบอร์ในเมือง")
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  const examinerInput = new TextInputBuilder()
    .setCustomId("examinerName")
    .setLabel("ชื่อผู้คุมสอบ")
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  const steamLinkInput = new TextInputBuilder()
    .setCustomId("steamLink")
    .setLabel("ลิงค์ Steam")
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  modal.addComponents(
    new ActionRowBuilder().addComponents(nameInput),
    new ActionRowBuilder().addComponents(ageInput),
    new ActionRowBuilder().addComponents(phoneInput),
    new ActionRowBuilder().addComponents(examinerInput),
    new ActionRowBuilder().addComponents(steamLinkInput)
  );
  return modal;
}

async function handleButton(interaction) {
  if (interaction.customId.startsWith("form_apply_")) {
    const department = interaction.customId.slice("form_apply_".length);

    const existingMember = await db.findMember(interaction.user.id);
    if (existingMember) {
      return interaction.reply({
        embeds: [embeds.errorEmbed("คุณเป็นสมาชิกในระบบอยู่แล้ว ไม่จำเป็นต้องสมัครใหม่")],
        flags: MessageFlags.Ephemeral,
      });
    }

    const pending = await db.findPendingApplication(interaction.user.id);
    if (pending) {
      return interaction.reply({
        embeds: [embeds.errorEmbed(`คุณมีใบสมัคร #${pending.id} ที่ยังรอการตรวจสอบอยู่แล้ว`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    return interaction.showModal(applicationModal(department));
  }

  if (interaction.customId.startsWith("form_approve_") || interaction.customId.startsWith("form_reject_")) {
    return handleDecision(interaction);
  }
}

async function handleModalSubmit(interaction) {
  if (!interaction.customId.startsWith("form_modal_")) return;

  const department = interaction.customId.slice("form_modal_".length);
  const gameName = interaction.fields.getTextInputValue("name").trim();
  const age = interaction.fields.getTextInputValue("age").trim();
  const phone = interaction.fields.getTextInputValue("phone").trim();
  const examinerName = interaction.fields.getTextInputValue("examinerName").trim();
  const steamLink = interaction.fields.getTextInputValue("steamLink").trim();

  if (!gameName || !age || !phone || !examinerName || !steamLink) {
    return interaction.reply({
      embeds: [embeds.errorEmbed("กรุณากรอกข้อมูลให้ครบถ้วน")],
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const existingMember = await db.findMember(interaction.user.id);
  if (existingMember) {
    return interaction.editReply({
      embeds: [embeds.errorEmbed("คุณเป็นสมาชิกในระบบอยู่แล้ว ไม่จำเป็นต้องสมัครใหม่")],
    });
  }

  const pending = await db.findPendingApplication(interaction.user.id);
  if (pending) {
    return interaction.editReply({
      embeds: [embeds.errorEmbed(`คุณมีใบสมัคร #${pending.id} ที่ยังรอการตรวจสอบอยู่แล้ว`)],
    });
  }

  // แปลงลิงก์ Steam ที่กรอกเป็น Steam Hex ให้อัตโนมัติ (รองรับทั้งลิงก์ /profiles/ และลิงก์ vanity /id/)
  // ถ้าแปลงไม่สำเร็จ (เช่น ลิงก์ผิดรูปแบบ) จะไม่ทำให้การสมัครล้มเหลว แค่เว้นค่า Steam Hex ไว้ให้แอดมินเช็คเอง
  const steamHexResult = await steamId.resolveSteamId64(steamLink);
  const steamHex = steamHexResult.ok ? steamId.steamId64ToHex(steamHexResult.steamId64) : null;

  const application = await db.addApplication({
    discordId: interaction.user.id,
    discordName: interaction.user.tag,
    department,
    gameName,
    age,
    phone,
    examinerName,
    steamLink,
    steamHex,
    createdAt: time.nowIso(),
  });

  // เปลี่ยนชื่อเล่นในดิสคอร์ดเป็นชื่อในเกมทันทีที่ยื่นใบสมัคร (ถ้าเปลี่ยนไม่สำเร็จจะไม่ทำให้การสมัครล้มเหลว)
  const nicknameResult = await setNickname(interaction, interaction.user.id, gameName);

  const channelId = config.applicationChannelId;
  let posted = false;

  if (channelId && !channelId.startsWith("ใส่_")) {
    try {
      const reviewChannel = await interaction.client.channels.fetch(channelId);
      if (reviewChannel) {
        const message = await reviewChannel.send({
          embeds: [embeds.applicationReviewEmbed(application)],
          components: [embeds.applicationReviewRow(application.id)],
        });
        await db.setApplicationReviewMessage(application.id, reviewChannel.id, message.id);
        posted = true;
      }
    } catch (err) {
      console.error("ส่งใบสมัครเข้าห้องผู้อนุมัติไม่สำเร็จ:", err.message);
    }
  }

  await interaction.editReply({
    embeds: [
      embeds.successEmbed(
        posted
          ? `ส่งใบสมัคร #${application.id} เข้าหน่วยงาน ${department} เรียบร้อยแล้ว กรุณารอผลการพิจารณาจากผู้อนุมัติ`
          : `บันทึกใบสมัคร #${application.id} เรียบร้อยแล้ว แต่ยังไม่ได้ตั้งค่าห้องผู้อนุมัติ (applicationChannelId) กรุณาแจ้งแอดมิน`
      ),
    ],
  });

  await sendLog(
    interaction.client,
    "ใบสมัคร",
    embeds.adminActionEmbed("📝 ใบสมัครใหม่", `${interaction.user.tag} ส่งใบสมัครเข้าหน่วยงาน ${department}`, [
      { name: "ชื่อ", value: gameName, inline: true },
      { name: "อายุ", value: age, inline: true },
      { name: "เบอร์ในเมือง", value: phone, inline: true },
      { name: "ชื่อผู้คุมสอบ", value: examinerName, inline: true },
      { name: "ลิงค์ Steam", value: steamLink, inline: true },
      { name: "Steam Hex", value: formatSteamHex(steamHex), inline: true },
    ])
  );

  // ถ้าเปลี่ยนชื่อเล่นไม่สำเร็จ แจ้งเตือนห้อง log แอดมิน
  if (!nicknameResult.ok) {
    await sendLog(
      interaction.client,
      "แอดมิน",
      embeds.errorEmbed(
        `เปลี่ยนชื่อเล่นให้ <@${interaction.user.id}> ตอนยื่นใบสมัคร #${application.id} ไม่สำเร็จ (เหตุผล: ${nicknameResult.reason})`
      )
    );
  }
}

async function handleDecision(interaction) {
  if (!isAdmin(interaction)) {
    return interaction.reply({
      embeds: [embeds.errorEmbed("เฉพาะผู้อนุมัติ (แอดมิน) เท่านั้นที่กดปุ่มนี้ได้")],
      flags: MessageFlags.Ephemeral,
    });
  }

  const approve = interaction.customId.startsWith("form_approve_");
  const id = Number(interaction.customId.slice(approve ? "form_approve_".length : "form_reject_".length));

  await interaction.deferUpdate();

  const status = approve ? "อนุมัติ" : "ปฏิเสธ";
  const application = await db.decideApplication(id, status, interaction.user.id, time.nowIso());

  if (!application) {
    return interaction.followUp({
      embeds: [embeds.errorEmbed("ใบสมัครนี้ถูกตัดสินไปแล้ว หรือไม่พบข้อมูล")],
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.editReply({
    embeds: [embeds.applicationReviewEmbed(application, `<@${interaction.user.id}>`)],
    components: [embeds.applicationReviewRow(application.id, true)],
  });

  let roleResult = null; // null = ไม่ได้พยายามแจกยศ (ไม่ใช่การอนุมัติครั้งแรก หรือไม่ได้ตั้งค่า)
  let approveNicknameResult = null;

  if (approve) {
    const alreadyMember = await db.findMember(application.discordId);
    if (!alreadyMember) {
      const defaultPosition = config.positions?.[config.positions.length - 1] || "สมาชิกใหม่";
      const newBadge = await db.addMember({
        discordId: application.discordId,
        discordName: application.discordName,
        gameName: application.gameName,
        department: application.department,
        position: defaultPosition,
        registeredAt: time.nowIso(),
        steamLink: application.steamLink,
        steamHex: application.steamHex,
      });

      try {
        const roster = require("../utils/roster");
        await roster.refreshRoster(interaction.client);
      } catch (err) {
        console.error("อัปเดตห้องรายชื่อหลังอนุมัติใบสมัครไม่สำเร็จ:", err.message);
      }

      roleResult = await assignRoles(
        interaction,
        application.discordId,
        rolesForNewMember(defaultPosition, config.autoRoleIds, config.positionRoleIds)
      );

      // เปลี่ยนชื่อเล่นเป็นรูปแบบสมาชิกจริง: "#เลขประจำตัว [ตำแหน่ง] ชื่อในเกม"
      approveNicknameResult = await setNickname(
        interaction,
        application.discordId,
        embeds.memberNickname({ badgeNumber: newBadge, position: defaultPosition, gameName: application.gameName })
      );
    }
  }

  try {
    const applicant = await interaction.client.users.fetch(application.discordId);
    await applicant.send({ embeds: [embeds.applicationResultEmbed(application, interaction.guildId)] });
  } catch (err) {
    console.error(`ส่ง DM แจ้งผลใบสมัคร #${application.id} ไม่สำเร็จ (อาจปิดรับ DM):`, err.message);
  }

  const logFields = [
    { name: "ชื่อ", value: application.gameName, inline: true },
    { name: "อายุ", value: application.age, inline: true },
    { name: "เบอร์ในเมือง", value: application.phone, inline: true },
    { name: "ชื่อผู้คุมสอบ", value: application.examinerName, inline: true },
    { name: "ลิงค์ Steam", value: application.steamLink, inline: true },
    { name: "Steam Hex", value: formatSteamHex(application.steamHex), inline: true },
  ];

  if (roleResult) {
    if (roleResult.added?.length) {
      logFields.push({ name: "แจกยศสำเร็จ", value: roleResult.added.join(" "), inline: false });
    }
    if (roleResult.failed?.length) {
      logFields.push({ name: "แจกยศไม่สำเร็จ", value: roleResult.failed.join("\n"), inline: false });
    }
    if (roleResult.reason) {
      logFields.push({ name: "แจกยศไม่สำเร็จ", value: roleResult.reason, inline: false });
    }
  }

  if (approveNicknameResult?.ok) {
    logFields.push({ name: "เปลี่ยนชื่อเล่นสำเร็จ", value: approveNicknameResult.nickname, inline: false });
  }

  await sendLog(
    interaction.client,
    "ใบสมัคร",
    embeds.adminActionEmbed(
      approve ? "✅ อนุมัติใบสมัคร" : "❌ ปฏิเสธใบสมัคร",
      `<@${interaction.user.id}> ${approve ? "อนุมัติ" : "ปฏิเสธ"} ใบสมัคร #${application.id} ของ <@${application.discordId}>`,
      logFields
    )
  );

  // ถ้าแจกยศไม่สำเร็จ ให้แจ้งเตือนเข้าห้อง log แอดมินด้วย เพื่อให้แก้ไขให้ทันที
  if (roleResult && !roleResult.ok) {
    await sendLog(
      interaction.client,
      "แอดมิน",
      embeds.errorEmbed(
        `แจกยศอัตโนมัติให้ <@${application.discordId}> ไม่สำเร็จบางส่วน/ทั้งหมด กรุณาแจกยศด้วยตนเอง (เหตุผล: ${
          roleResult.reason || roleResult.failed?.join(", ")
        })`
      )
    );
  }

  // ถ้าเปลี่ยนชื่อเล่นตอนอนุมัติไม่สำเร็จ ให้แจ้งเตือนห้อง log แอดมินเช่นกัน
  if (approveNicknameResult && !approveNicknameResult.ok) {
    await sendLog(
      interaction.client,
      "แอดมิน",
      embeds.errorEmbed(
        `เปลี่ยนชื่อเล่นให้ <@${application.discordId}> ตอนอนุมัติไม่สำเร็จ กรุณาเปลี่ยนด้วยตนเอง (เหตุผล: ${approveNicknameResult.reason})`
      )
    );
  }
}

module.exports = { handleButton, handleModalSubmit };
