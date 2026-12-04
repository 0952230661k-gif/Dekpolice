อัปเดต: ปุ่ม "แอดมิน" ตัดเวลาสตอรี่ (เลือกหลายคน / ตัดทั้งหมด + หมายเหตุ)

วิธีใช้: คัดลอกโฟลเดอร์ src ในนี้ไปวางทับ src ของโปรเจกต์ (เขียนทับไฟล์เดิม) แล้ว restart บอท
ไฟล์ที่เปลี่ยน:
  src/utils/db.js
  src/utils/story.js
  src/handlers/storyHandler.js
  src/handlers/adminPanelHandler.js
หลัง restart ให้โพสต์แผงสตอรี่ใหม่ (/storyPanel) เพื่อให้ปุ่ม "แอดมิน" โผล่

---
อัปเดต: ระบบประกาศรายชื่อผู้มีสิทธิ์สอบเลื่อนยศ (นักเรียน→จ่า, จ่า→ผู้หมวด)
ไฟล์ใหม่: src/utils/promotion.js, src/commands/promotionCheck.js,
          src/commands/admin/promotionAnnounce.js, src/commands/admin/setPositionSince.js
ไฟล์ที่แก้: config.json, src/utils/db.js, src/index.js
วิธีใช้: ใส่ promotionChannelId ใน config.json → npm run deploy → restart → /ประกาศสอบเลื่อนยศ
ตั้ง promotionChannelId แล้ว บอทจะโพสต์ประกาศลงห้องนั้นเองตอนเปิดบอท (ไม่ต้องพิมพ์คำสั่ง) และอัปเดตข้อความเดิมต่อไป
