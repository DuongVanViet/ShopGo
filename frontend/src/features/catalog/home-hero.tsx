import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  MapPin,
  PackageCheck,
  Pause,
  Percent,
  Play,
  ShoppingBag,
} from 'lucide-react';

const slides = [
  {
    id: 'shopping',
    kicker: 'Đặt hàng siêu thị online',
    title: 'Chọn hàng trước',
    highlight: 'Đến lấy sau',
    description: 'Mua sắm nhanh chóng, không cần xếp hàng và chủ động thời gian của bạn.',
    action: 'Đặt hàng ngay',
    icon: ShoppingBag,
  },
  {
    id: 'offers',
    kicker: 'Ưu đãi ShopGo',
    title: 'Mua sắm giá tốt',
    highlight: 'Ưu đãi tại cửa hàng',
    description: 'Xem những sản phẩm đang giảm giá tại cửa hàng bạn chọn.',
    action: 'Xem sản phẩm giảm giá',
    icon: Percent,
  },
  {
    id: 'pickup',
    kicker: 'Hướng dẫn mua sắm',
    title: 'Đặt hàng dễ dàng',
    highlight: 'Nhận hàng đúng hẹn',
    description: 'Chọn khung giờ, theo dõi đơn và xuất trình mã QR tại quầy nhận hàng.',
    action: 'Xem hướng dẫn',
    icon: CalendarDays,
  },
] as const;

const slideDuration = 2500;

export function HomeHero({ onOffers }: { onOffers: () => void }) {
  const [active, setActive] = useState(0);
  const [autoPlay, setAutoPlay] = useState<boolean | null>(null);
  const [reducedMotion, setReducedMotion] = useState(true);
  const [hovered, setHovered] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const playing = autoPlay ?? !reducedMotion;

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateMotion = () => setReducedMotion(motion.matches);
    const updateVisibility = () => setPageVisible(!document.hidden);
    updateMotion();
    updateVisibility();
    motion.addEventListener('change', updateMotion);
    document.addEventListener('visibilitychange', updateVisibility);
    return () => {
      motion.removeEventListener('change', updateMotion);
      document.removeEventListener('visibilitychange', updateVisibility);
    };
  }, []);

  useEffect(() => {
    if (!playing || hovered || !pageVisible) return;
    const timer = window.setTimeout(() => {
      setActive((current) => (current + 1) % slides.length);
    }, slideDuration);
    return () => window.clearTimeout(timer);
  }, [active, hovered, pageVisible, playing]);

  function showSlide(index: number) {
    setAutoPlay(false);
    setActive((index + slides.length) % slides.length);
  }

  return (
    <section className="shopgo-retail-hero" aria-label="Giới thiệu ShopGo">
      <h1 className="sr-only">Đặt hàng siêu thị online trên ShopGo</h1>
      <div className="shopgo-retail-hero-controls" role="group" aria-label="Điều khiển banner">
        <button
          type="button"
          aria-label={playing ? 'Tạm dừng tự chuyển slide' : 'Bật tự chuyển slide'}
          onClick={() => setAutoPlay(!playing)}
        >
          {playing ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
        </button>
        <button type="button" aria-label="Slide trước" onClick={() => showSlide(active - 1)}>
          <ChevronLeft size={21} aria-hidden="true" />
        </button>
        {slides.map((slide, index) => (
          <button
            key={slide.id}
            type="button"
            className="shopgo-retail-hero-dot"
            aria-label={`Xem slide ${index + 1} · ${slide.title}`}
            aria-current={active === index ? 'true' : undefined}
            onClick={() => showSlide(index)}
          >
            <span aria-hidden="true" />
          </button>
        ))}
        <button type="button" aria-label="Slide tiếp theo" onClick={() => showSlide(active + 1)}>
          <ChevronRight size={21} aria-hidden="true" />
        </button>
      </div>
      <div
        className="shopgo-retail-hero-track"
        aria-live={playing ? 'off' : 'polite'}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => setAutoPlay(false)}
        onTouchStart={(event) => {
          const touch = event.touches[0];
          touchStart.current =
            event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
        }}
        onTouchCancel={() => (touchStart.current = null)}
        onTouchEnd={(event) => {
          const start = touchStart.current;
          touchStart.current = null;
          if (!start) return;
          const touch = event.changedTouches[0];
          const horizontal = touch.clientX - start.x;
          const vertical = touch.clientY - start.y;
          if (Math.abs(horizontal) >= 50 && Math.abs(horizontal) > Math.abs(vertical)) {
            showSlide(active + (horizontal < 0 ? 1 : -1));
          }
        }}
      >
        {slides.map((slide, index) => {
          const current = index === active;
          const Icon = slide.icon;
          const actionClass = 'button shopgo-retail-hero-action';
          const actionContent = (
            <>
              <Icon size={19} aria-hidden="true" /> {slide.action}
              <ArrowRight size={17} aria-hidden="true" />
            </>
          );
          return (
            <div
              key={slide.id}
              className={`shopgo-retail-hero-slide hero-${slide.id}`}
              data-current={current}
              role="group"
              aria-roledescription="slide"
              aria-label={`${index + 1} / ${slides.length}`}
              aria-hidden={!current}
              inert={!current}
            >
              <div className="shopgo-retail-hero-copy">
                <p className="shopgo-retail-kicker">{slide.kicker}</p>
                <h2>
                  {slide.title}
                  <span>{slide.highlight}</span>
                </h2>
                <p>{slide.description}</p>
                {slide.id === 'shopping' && (
                  <div className="shopgo-retail-hero-points">
                    <span>
                      <CheckCircle2 size={18} aria-hidden="true" /> Đặt hàng nhanh
                    </span>
                    <span>
                      <Clock3 size={18} aria-hidden="true" /> Nhận đúng hẹn
                    </span>
                    <span>
                      <PackageCheck size={18} aria-hidden="true" /> Không xếp hàng
                    </span>
                  </div>
                )}
                {slide.id === 'offers' ? (
                  <button type="button" className={actionClass} onClick={onOffers}>
                    {actionContent}
                  </button>
                ) : (
                  <Link
                    href={slide.id === 'pickup' ? '/huong-dan' : '#san-pham'}
                    className={actionClass}
                  >
                    {actionContent}
                  </Link>
                )}
              </div>
              <div className="shopgo-retail-hero-media" aria-hidden="true">
                {slide.id === 'shopping' && (
                  <>
                    <div className="shopgo-retail-floating-card card-order">
                      <ShoppingBag size={20} /> <span>Đặt hàng online</span>{' '}
                      <CheckCircle2 size={16} />
                    </div>
                    <div className="shopgo-retail-floating-card card-time">
                      <Clock3 size={21} /> <span>Chọn giờ lấy hàng</span>
                    </div>
                    <div className="shopgo-retail-floating-card card-pickup">
                      <MapPin size={21} /> <span>Đến điểm lấy hàng</span>
                    </div>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
