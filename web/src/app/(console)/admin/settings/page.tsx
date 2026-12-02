import { SettingsClient } from "@/components/admin/settings/SettingsClient";

// 콘솔 설정 — 기존 카드/스위치 UI와 현재 지원하는 자동 중복 검토 설정.
// 데이터 로드·상호작용이 클라이언트라 SettingsClient 로 위임해요.
export default function AdminSettingsPage() {
  return <SettingsClient />;
}
