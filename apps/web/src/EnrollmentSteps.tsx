export function EnrollmentSteps({ current }: { current: 1 | 2 | 3 }) {
  const steps = ['ยืนยันอีเมล', 'โปรไฟล์และรหัสผ่าน', 'เริ่มเรียน'];
  return (
    <ol className="enrollment-steps" aria-label="ขั้นตอนสมัครเรียน">
      {steps.map((label, index) => {
        const number = (index + 1) as 1 | 2 | 3;
        const complete = number < current;
        const active = number === current;
        return (
          <li
            key={label}
            className={complete ? 'is-complete' : active ? 'is-current' : ''}
            aria-current={active ? 'step' : undefined}
          >
            <span className="enrollment-step-number" aria-hidden="true">
              {complete ? (
                <svg viewBox="0 0 24 24">
                  <path d="m5 12.5 4.2 4.2L19 7" />
                </svg>
              ) : (
                number
              )}
            </span>
            <span>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
