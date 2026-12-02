import LoginClient from "./LoginClient";
import { LocaleSwitcher } from "@/components/LocaleSwitcher";

export default function LoginPage() {
  return (
    <>
      <div className="absolute right-4 top-4 z-10"><LocaleSwitcher /></div>
      <LoginClient />
    </>
  );
}
