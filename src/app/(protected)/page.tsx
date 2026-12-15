// import HeroCarousel from "@/components/hero-carousel";
import TorrentsPage from "./torrents/page";

export const metadata = {
  title: "首页",
};

export const dynamic = "force-dynamic";

export default function HomePage() {
  // 首页原有内容（暂时下线，后续启用）
  // return (
  //   <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
  //     <HeroCarousel />
  //   </div>
  // );

  // 种子资源列表迁移到首页展示
  return <TorrentsPage />;
}
