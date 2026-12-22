# MUSIC IN THE GARDEN — Full Band Live Voting System

ระบบเว็บไซต์โหวตวงดนตรี **Full Band** ธีม **MUSIC IN THE GARDEN** (*All Music is Beautiful • 5 February 2027 • SMO คณะวิศวกรรมศาสตร์*) รองรับการแยก Subdomain ระหว่าง **หน้าโหวต / หน้าแอดมิน / หน้าจอเวที**, คิวอาร์โค้ดพร้อมเพย์ล็อกยอด, สแกนตรวจ Mini-QR สลิปธนาคารไทยอัตโนมัติ, ป้องกันสลิปซ้ำฝั่งเซิร์ฟเวอร์ และเชื่อมฐานข้อมูลกลางบน **Vercel Blob**

## โครงสร้าง Subdomain (แยกสิทธิ์อัตโนมัติตามชื่อโดเมน)

| โหมด | รูปแบบ Subdomain | หน้าที่และความปลอดภัย |
| :--- | :--- | :--- |
| **หน้าโหวต (Public)** | `*-vote.vercel.app` หรือ `vote.<domain>` | แสดงหน้าโหวต + อันดับสด **ซ่อนและลบหน้าแอดมินออกทั้งหมด** อัปเดตผลสดอัตโนมัติทุก 6 วินาที |
| **หน้าแอดมิน (SMO)** | `*-admin.vercel.app` หรือ `admin.<domain>` | ล็อกอินด้วย PIN ฝั่งเซิร์ฟเวอร์ (ค่าเริ่มต้น `1234`) ตั้งค่า QR, เพิ่ม/ลดวง Full Band, เปิด/ปิด Golden Hour ×2, ตรวจสลิป, Export CSV |
| **หน้าจอเวที (Stage)** | `*-stage.vercel.app` หรือ `stage.<domain>` | โหมดเต็มจอสำหรับโปรเจกเตอร์ในงาน พร้อม QR สแกนเข้าหน้าโหวตและข้อความเชียร์สด อัปเดตทุก 4 วินาที |

## ฟีเจอร์หลัก

1. **โหวต 3 ขั้นตอน + ตรวจสลิปธนาคารไทยอัตโนมัติ**
   - แพ็กเกจขั้นบันไดเริ่มต้น 20 บาท (ฐาน 10 บาท/โหวต โบนัสสูงสุด +60%) พร้อมรองรับโปรโมชั่น **Golden Hour Encore ×2** และ **Early Bloom +20%**
   - กำหนด QR รับเงินได้ 2 แบบ: **PromptPay QR ล็อกยอดอัตโนมัติ** หรือ **อัปโหลดรูป QR ของงานเอง**
   - สแกน **BOT Mini-QR** บนสลิปธนาคารไทย (KBANK, SCB, KTB, BBL, BAY, TTB, ออมสิน ฯลฯ) ตรวจสอบ CRC-16 และป้องกันสลิปซ้ำฝั่งเซิร์ฟเวอร์
   - รองรับเชื่อมต่อ API ตรวจสลิปธนาคารจริง (**SlipOK** / **EasySlip**) ผ่าน `/api/verify-slip`
2. **ฐานข้อมูลกลางบน Cloud (`/api/state` + Vercel Blob)**
   - ทุก Subdomain อ่านและเขียนข้อมูลจาก Vercel Blob Private Store เดียวกัน (Region `sin1` Singapore)

## การรันทดสอบในเครื่อง (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File .\serve.ps1
```

- โหมดรวมทุกแท็บ: `http://localhost:8090/`
- ทดสอบโหมดหน้าโหวต (ซ่อนแอดมิน): `http://localhost:8090/?mode=vote`
- ทดสอบโหมดหน้าแอดมิน: `http://localhost:8090/?mode=admin`
- ทดสอบโหมดจอเวที: `http://localhost:8090/?mode=stage`
