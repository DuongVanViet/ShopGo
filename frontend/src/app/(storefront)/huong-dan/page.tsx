'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { ErrorBox, Loading, PageTitle } from '@/components/ui';
import { useResource } from '@/hooks/use-resource';
import { useShop } from '@/store/shop';

interface GuideArticle {
  id: string;
  title: string;
  paragraphs: string[];
  link?: { href: string; title: string };
}

export default function Page() {
  const shop = useShop();
  const guide = useResource<GuideArticle[]>('/guide/articles');
  useEffect(() => {
    if (!guide.data || !window.location.hash) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [guide.data]);

  return (
    <div className="container">
      <PageTitle
        title="Hướng dẫn ShopGo"
        subtitle="Tìm cách mua, thanh toán, nhận hàng và dùng các tính năng của ShopGo."
      />
      <ErrorBox error={guide.error} retry={guide.refresh} />
      {guide.loading && <Loading />}
      {guide.data && (
        <div className="stack">
          <nav className="panel row wrap" aria-label="Chủ đề hướng dẫn">
            {guide.data.map((article) => (
              <a className="text-button" href={'#' + article.id} key={article.id}>
                {article.title}
              </a>
            ))}
          </nav>
          {guide.data.map((article) => (
            <article
              className="panel stack"
              id={article.id}
              key={article.id}
              style={{ scrollMarginTop: '8rem' }}
            >
              <h2>{article.title}</h2>
              {article.paragraphs.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
              {article.link && (
                <Link className="text-button" href={article.link.href}>
                  {article.link.title} <ArrowRight size={15} />
                </Link>
              )}
            </article>
          ))}
        </div>
      )}
      {process.env.NEXT_PUBLIC_DEMO_MODE !== 'false' && (
        <details className="panel" style={{ marginTop: 20 }}>
          <summary>Thử quy trình bằng tài khoản mẫu</summary>
          <p className="muted">
            Trong môi trường local, có thể dùng tài khoản mẫu để đặt một đơn, soạn hàng và bàn giao
            tại quầy.
          </p>
          <div className="row wrap">
            <button className="button" onClick={shop.openDemoAuth}>
              Chọn tài khoản mẫu
            </button>
            <Link className="text-button" href="/soan-hang">
              Đến khu soạn
            </Link>
            <Link className="text-button" href="/nhan-hang">
              Đến quầy nhận
            </Link>
            <Link className="text-button" href="/he-thong">
              Thêm dữ liệu
            </Link>
            <Link className="text-button" href="/quan-ly">
              Quản lý cửa hàng
            </Link>
          </div>
        </details>
      )}
    </div>
  );
}
