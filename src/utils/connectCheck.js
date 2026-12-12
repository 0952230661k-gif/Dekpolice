/**
 * ตรวจว่าทำไมบอทต่อ Discord ไม่ได้ แล้วเขียนสาเหตุลง Logs (ดูได้ในหน้า Logs ของ Render)
 * แค่ตรวจและรายงาน ไม่เปลี่ยนการทำงานของบอท
 */
async function checkDiscord(token) {
  try {
    const res = await fetch("https://discord.com/api/v10/gateway/bot", {
      headers: { Authorization: `Bot ${token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const limit = (await res.json()).session_start_limit || {};
      console.log(`[ตรวจเชื่อมต่อ] ✅ ติดต่อ Discord ได้ โทเค็นถูกต้อง (ล็อกอินได้อีก ${limit.remaining}/${limit.total} ครั้ง)`);
    } else if (res.status === 401) {
      console.error("[ตรวจเชื่อมต่อ] ❌ โทเค็นไม่ถูกต้อง (401) — Reset Token แล้วใส่ค่าใหม่ใน DISCORD_TOKEN");
    } else if (res.status === 429) {
      console.error(
        `[ตรวจเชื่อมต่อ] ❌ Discord บล็อกชั่วคราว (429) รออีก ${res.headers.get("retry-after") || "?"} วินาที — ` +
          "บน Render มักเกิดจาก IP ที่ใช้ร่วมกับคนอื่น อย่ากดรีสตาร์ทซ้ำๆ ถ้าไม่หายให้ย้าย Region หรือย้ายโฮสต์"
      );
    } else {
      console.error(`[ตรวจเชื่อมต่อ] ❌ Discord ตอบกลับสถานะ ${res.status}`);
    }
  } catch (err) {
    console.error(`[ตรวจเชื่อมต่อ] ❌ ติดต่อ discord.com ไม่ได้: ${err.cause?.code || err.message}`);
  }
}

function watchLogin(client, ms = 60000) {
  setTimeout(() => {
    if (!client.isReady()) {
      console.error(`[ตรวจเชื่อมต่อ] ❌ ผ่านไป ${ms / 1000} วินาทีแล้วบอทยังไม่ออนไลน์ — ดูข้อความ [ตรวจเชื่อมต่อ] ด้านบน`);
    }
  }, ms).unref();
}

module.exports = { checkDiscord, watchLogin };
