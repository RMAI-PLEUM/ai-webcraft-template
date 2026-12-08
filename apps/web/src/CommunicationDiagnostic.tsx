export type MailDiagnostic = { jobId: string; category: string; reasonCode: string | null };

const reasons: Record<string, string> = {
  MAIL_ACTIVATION_EXPIRED: 'ลิงก์เปิดบัญชีหมดอายุแล้ว ห้ามส่งลิงก์เดิมซ้ำ',
  MAIL_ACTIVATION_SUPERSEDED: 'ลิงก์นี้ถูกแทนที่ด้วยลิงก์ใหม่แล้ว ห้ามส่งลิงก์เดิมซ้ำ',
  MAIL_ACTIVATION_USED: 'ลิงก์เปิดบัญชีถูกใช้งานแล้ว ไม่ต้องส่งลิงก์เดิมซ้ำ',
  MAIL_ACTIVATION_STALE: 'ลิงก์เปิดบัญชีใช้ไม่ได้ ต้องตรวจสอบสถานะก่อนดำเนินการ',
  MAIL_RECOVERY_STALE: 'ลิงก์ตั้งรหัสผ่านใช้ไม่ได้แล้ว ห้ามส่งลิงก์เดิมซ้ำ',
  MAIL_PROVIDER_RECIPIENT_INVALID_REQUIRES_REVIEW:
    'ผู้ให้บริการปฏิเสธรูปแบบผู้รับ ต้องตรวจสอบข้อมูล ไม่ส่งซ้ำอัตโนมัติ',
  MAIL_PROVIDER_422_REQUIRES_REVIEW:
    'ผู้ให้บริการปฏิเสธคำขอ (422) ตรวจรายละเอียดใน Resend ก่อนดำเนินการ',
  MAIL_PROVIDER_RETRYABLE: 'ผู้ให้บริการยังไม่ยืนยันรับคำขอ ระบบจำกัดการลองใหม่ด้วยคำขอเดิม',
  MAIL_PROVIDER_NOT_CONFIGURED: 'การตั้งค่าผู้ให้บริการยังไม่พร้อม ต้องตรวจสอบก่อนส่ง',
};

export function CommunicationDiagnostic({ diagnostic }: { diagnostic: MailDiagnostic }) {
  const testData = diagnostic.category === 'STAGING_TEST_DATA';
  return (
    <span className="communication-diagnostic">
      <strong>
        {testData
          ? 'ข้อมูลทดสอบ Staging'
          : diagnostic.category === 'STALE_LINK'
            ? 'ลิงก์เก่าใช้ไม่ได้'
            : 'สถานะการส่งอีเมล'}
      </strong>
      {testData && (
        <>
          <br />
          ผู้รับเป็นโดเมนตัวอย่างหรือรายการจำลอง จัดเป็นประวัติทดสอบ ไม่ส่งออกจากคิว Staging
          และไม่ปิดแจ้งเตือนอัตโนมัติ
        </>
      )}
      {diagnostic.reasonCode && (
        <>
          <br />
          {reasons[diagnostic.reasonCode] ?? 'ต้องตรวจสอบรหัสข้อผิดพลาดก่อนดำเนินการ'}
          <br />
          <code>{diagnostic.reasonCode}</code>
        </>
      )}
      <br />
      <small>อ้างอิงงาน: {diagnostic.jobId}</small>
    </span>
  );
}
