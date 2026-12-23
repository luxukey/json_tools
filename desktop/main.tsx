import "@/app/globals.css";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NextIntlClientProvider } from "next-intl";
import { createRoot } from "react-dom/client";
import english from "../messages/en.json";
import chinese from "../messages/zh.json";
import DesktopEditor from "./DesktopEditor";
import "./local-monaco";

const isChinese = navigator.language.startsWith("zh");
const locale = isChinese ? "zh" : "en";
document.documentElement.lang = locale;

createRoot(document.getElementById("root")!).render(
  <NextIntlClientProvider locale={locale} messages={isChinese ? chinese : english}>
    <TooltipProvider delayDuration={0}>
      <DesktopEditor isChinese={isChinese} />
    </TooltipProvider>
    <Toaster richColors position="bottom-right" />
  </NextIntlClientProvider>,
);
