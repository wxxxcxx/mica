// Mobile bottom tab bar for the primary views. Consumes the app
// context directly instead of receiving shell state as props.
import { Folder, Home, Inbox, Plus, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { tr } from "@/lib/i18n";
import { useVaultContext, useNavigationContext, useSearchContext } from "@/app/context";
import { useTranslation } from "@/app/preferences";

export function MobileTabBar() {
  const { lang } = useTranslation();
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const search = useSearchContext();
  const { view, navigate, openNewNote } = navigation;
  const { inboxCount } = vault;
  const { setSearchScope, setSearchAutoFocus, searchScrollRef } = search;
  return (
    <nav className="mobile-tabbar" aria-label={tr(lang, "主导航", "Main navigation")}>
      <button
        type="button"
        className={cn("tab-btn", view === "home" && "active")}
        aria-current={view === "home" ? "page" : undefined}
        onClick={() => navigate("home")}
      >
        <Home className="size-5" />
        <span>{tr(lang, "主页", "Home")}</span>
      </button>
      <button
        type="button"
        className={cn("tab-btn", view === "files" && "active")}
        aria-current={view === "files" ? "page" : undefined}
        onClick={() => navigate("files")}
      >
        <Folder className="size-5" />
        <span>{tr(lang, "文件", "Files")}</span>
      </button>
      <button
        type="button"
        className="tab-btn tab-new"
        onClick={openNewNote}
        aria-label={tr(lang, "新建笔记", "New note")}
      >
        <span className="tab-plus"><Plus className="size-6" /></span>
      </button>
      <button
        type="button"
        className={cn("tab-btn", view === "search" && "active")}
        aria-current={view === "search" ? "page" : undefined}
        onClick={() => {
          if (view !== "search") {
            setSearchScope("all");
            searchScrollRef.current = 0;
            setSearchAutoFocus(true);
            navigate("search");
          }
        }}
      >
        <Search className="size-5" />
        <span>{tr(lang, "搜索", "Search")}</span>
      </button>
      <button
        type="button"
        className={cn("tab-btn", view === "inbox" && "active")}
        aria-current={view === "inbox" ? "page" : undefined}
        onClick={() => navigate("inbox")}
      >
        <span className="tab-icon-wrap">
          <Inbox className="size-5" />
          {inboxCount > 0 && <span className="tab-badge">{inboxCount > 99 ? "99+" : inboxCount}</span>}
        </span>
        <span>{tr(lang, "收件箱", "Inbox")}</span>
      </button>
        </nav>
  );
}
