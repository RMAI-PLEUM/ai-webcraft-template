/** Test fixture only: one dead button and one dead link, to prove the link audit catches them. */
export function DeadControlsFixture() {
  return (
    <p>
      <button>ปุ่มที่ไม่ทำอะไร</button>
      <a>ลิงก์ที่ไม่มีปลายทาง</a>
    </p>
  );
}
