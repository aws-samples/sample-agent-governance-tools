import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import "./globals.css";
import { Providers } from "./providers";

// 루트 레이아웃은 html/body/Providers 골격만 담당해요.
// 화면 셸(상단바·사이드바)은 route group 별로 분리:
//  - (portal)  : 일반 포탈 — TopBar + Sidebar
//  - (console) : 거버넌스 Admin 콘솔 — 상단바 없이 AdminSidebar 만
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("common");
  return { title: t("appTitle"), description: t("appDescription") };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // `lang` 은 하드코딩하면 안 돼요 — 스크린리더 발음과 브라우저 번역 제안이 여기를 봐요.
  const locale = await getLocale();

  return (
    <html lang={locale} className="h-full antialiased">
      <body className="flex min-h-full flex-col bg-background text-foreground">
        {/* 클라이언트 컴포넌트에서 `useTranslations` 를 쓰려면 이 provider 가 위에 있어야 해요.
            messages 는 서버에서 이미 로드된 것을 provider 가 물려받아요(따로 넘기지 않아요). */}
        <NextIntlClientProvider>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
