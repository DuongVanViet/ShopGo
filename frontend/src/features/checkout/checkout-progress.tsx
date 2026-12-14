import { Check } from 'lucide-react';

const steps = ['Giỏ hàng', 'Nhận hàng & thanh toán', 'Xác nhận đơn'];

export function CheckoutProgress({ current }: { current: 0 | 1 | 2 }) {
  return (
    <ol className="checkout-progress" aria-label="Các bước đặt hàng">
      {steps.map((label, index) => (
        <li
          key={label}
          aria-current={index === current ? 'step' : undefined}
          data-complete={index < current}
        >
          <span className="checkout-step-number" aria-hidden="true">
            {index < current ? <Check size={14} /> : index + 1}
          </span>
          {label}
        </li>
      ))}
    </ol>
  );
}
