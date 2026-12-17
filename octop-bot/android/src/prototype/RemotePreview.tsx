/**
 * 手机远程协同视觉原型（只用于评审，不接真实数据）。
 * 打开方式：?preview=remote 看全部画面；加 &screen=<id> 只看一屏；加 &theme=dark 看深色。
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Bot,
  CheckCircle2,
  Clock3,
  Ellipsis,
  FileText,
  FolderOpen,
  LayoutGrid,
  ListChecks,
  Loader2,
  Lock,
  LogOut,
  MessageCircle,
  MessageSquareText,
  Monitor,
  Moon,
  Pencil,
  Plus,
  RefreshCw,
  ScanLine,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Square,
  Users,
  WifiOff,
  Bell,
  Server,
} from "lucide-react";
import { OteamLogoMark } from "../components/OteamLogoMark";
import shell from "../components/MobileShell.module.less";
import extra from "../components/MobileV1Extra.module.less";
import pairing from "../components/PairingView.module.less";
import s from "./RemotePreview.module.less";

type ScreenId =
  | "login"
  | "scan"
  | "computers"
  | "empty"
  | "live"
  | "stopping"
  | "reconnect"
  | "asleep"
  | "more"
  | "device";

const SCREENS: { id: ScreenId; title: string; note: string }[] = [
  { id: "login", title: "连接电脑", note: "扫码添加个人电脑；已有 Oteam 账号或团队服务器也可直接登录" },
  { id: "scan", title: "扫码添加电脑", note: "不要求和电脑在同一个网络" },
  { id: "computers", title: "我的电脑", note: "已添加或同账号的电脑，显示在线 / 休眠 / 已退出" },
  { id: "empty", title: "还没找到电脑", note: "告诉用户去电脑上做什么，或者改用扫码" },
  { id: "live", title: "会话逐字同步", note: "电脑上的输出实时滚动，随时可以接着说或停止" },
  { id: "stopping", title: "停止待确认", note: "电脑确认真正停下之前，不显示“已停止”" },
  { id: "reconnect", title: "断网重连", note: "没送达的消息保留，连上后自动补发、补齐内容" },
  { id: "asleep", title: "电脑已休眠", note: "明确告诉用户原因，而不是看起来卡住" },
  { id: "more", title: "更多", note: "新增「我的电脑」「这台手机」入口" },
  { id: "device", title: "这台手机", note: "连接方式、当前电脑，电脑上可随时移除" },
];

const COMPUTER = "工作室 MacBook Pro";

function TopBar({
  title,
  status,
  tone = "online",
  actions = true,
}: {
  title: string;
  status: string;
  tone?: "online" | "warn" | "off";
  actions?: boolean;
}) {
  return (
    <header className={shell.topBar}>
      <button type="button" className={shell.topLeft}>
        <span className={shell.userAvatar}>Q</span>
        <div className={shell.titleBlock}>
          <h1>{title}</h1>
          <span className={s.statusLine} data-tone={tone}>
            {status}
          </span>
        </div>
      </button>
      {actions && (
        <div className={shell.topActions}>
          <button type="button" className={shell.iconBtn} aria-label="搜索">
            <Search size={20} />
          </button>
          <button type="button" className={shell.iconBtn} aria-label="新建">
            <Plus size={21} />
          </button>
        </div>
      )}
    </header>
  );
}

function BottomNav({ active = "messages" }: { active?: string }) {
  const items: [string, ReactNode, string][] = [
    ["messages", <MessageCircle size={22} />, "消息"],
    ["sessions", <MessageSquareText size={22} />, "会话"],
    ["workspaces", <FolderOpen size={22} />, "工作区"],
    ["board", <LayoutGrid size={22} />, "看板"],
    ["more", <Ellipsis size={22} />, "更多"],
  ];
  return (
    <nav className={shell.bottomNav}>
      {items.map(([key, icon, label]) => (
        <button
          key={key}
          type="button"
          className={shell.navItem}
          data-active={active === key || undefined}
        >
          {icon}
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

function MessageList() {
  const rows: [ReactNode, string, string, string, string, string?][] = [
    [<ListChecks size={19} />, "indigo", "跨仓联动：只改前端，后端保持只读", "带审批的任务", "21:18", "1 项待审批"],
    [<Users size={19} />, "sky", "产品研发协同组", "协作群聊", "进行中"],
    [<Bot size={19} />, "violet", "个人助手小 O", "个人助手", "进行中"],
    [<ListChecks size={19} />, "indigo", "优化本地会话加载与缓存", "带审批的任务", "进行中"],
  ];
  return (
    <div className={shell.list}>
      {rows.map(([icon, tone, title, sub, meta, tag]) => (
        <button key={title} type="button" className={shell.messageRow}>
          <span className={shell.itemAvatar} data-tone={tone}>
            {icon}
          </span>
          <div className={shell.rowBody}>
            <div className={shell.rowHead}>
              <strong>{title}</strong>
              <span className={shell.rowMeta}>{meta}</span>
            </div>
            <div className={shell.rowSub}>
              <span>{sub}</span>
              {tag && <em className={shell.pendingTag}>{tag}</em>}
            </div>
          </div>
        </button>
      ))}
    </div>
  );
}

function MainShell({
  status = `${COMPUTER} · 已连接`,
  tone = "online",
  children,
  overlay,
  nav = "messages",
  actions = true,
}: {
  status?: string;
  tone?: "online" | "warn" | "off";
  children?: ReactNode;
  overlay?: ReactNode;
  nav?: string;
  actions?: boolean;
}) {
  return (
    <div className={shell.shell}>
      <TopBar title="消息" status={status} tone={tone} actions={actions} />
      <main className={shell.content}>
        {children ?? (
          <>
            <div className={shell.pillRow}>
              {["全部", "发布任务", "协作群聊", "个人助手"].map((label, i) => (
                <button
                  key={label}
                  type="button"
                  className={shell.pill}
                  data-active={i === 0 || undefined}
                >
                  {label}
                </button>
              ))}
            </div>
            <MessageList />
          </>
        )}
      </main>
      <BottomNav active={nav} />
      {overlay}
    </div>
  );
}

function Sheet({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className={shell.sheetBackdrop}>
      <section className={shell.moreSheet} aria-label={title}>
        <div className={shell.sheetHeader}>
          <strong>{title}</strong>
          <button type="button" className={shell.sheetAction}>
            关闭
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

function LoginScreen() {
  return (
    <div className={pairing.page}>
      <div className={pairing.hero}>
        <div className={pairing.brandMark}>
          <OteamLogoMark size={40} />
        </div>
        <h1>Oteam 手机版</h1>
        <p className={pairing.subtitle}>
          用手机看电脑上的进度、回消息、处理审批。
        </p>
      </div>
      <div className={pairing.card}>
        <button type="button" className={s.primaryBtn}>
          <ScanLine size={18} />
          扫码添加电脑
        </button>
        <p className={s.hint}>扫一下电脑上的二维码就能连，不要求在同一个网络。</p>
        <div className={s.divider}>
          <span>或者</span>
        </div>
        <button type="button" className={s.outlineBtn}>
          <Server size={18} />
          用 Oteam 账号登录
        </button>
        <p className={s.hint}>连接已登录 Oteam 账号的电脑或团队服务器。</p>
      </div>
    </div>
  );
}

function ScanScreen() {
  return (
    <div className={s.scanPage}>
      <header className={s.scanHeader}>
        <button type="button" className={s.scanBack} aria-label="返回">
          <ArrowLeft size={22} />
        </button>
        <strong>扫码添加电脑</strong>
        <span />
      </header>
      <div className={s.scanFrame}>
        <i data-c="tl" />
        <i data-c="tr" />
        <i data-c="bl" />
        <i data-c="br" />
        <span className={s.scanBeam} />
      </div>
      <div className={s.scanCopy}>
        <strong>把电脑上的二维码放进框内</strong>
        <p>电脑上打开「设置 › 远程访问 › 添加手机」</p>
        <small>手机和电脑可以用不同的网络</small>
      </div>
    </div>
  );
}

const COMPUTERS: {
  name: string;
  state: "online" | "asleep" | "quit";
  detail: string;
  active?: boolean;
}[] = [
  { name: COMPUTER, state: "online", detail: "在线 · 2 个会话正在运行", active: true },
  { name: "家里的台式机", state: "asleep", detail: "休眠中 · 今天 20:41 最后在线" },
  { name: "公司 ThinkPad", state: "quit", detail: "Oteam 已退出 · 昨天 18:02 最后在线" },
];

function ComputersScreen() {
  return (
    <MainShell
      overlay={
        <Sheet title="我的电脑">
          <div className={shell.spaceList}>
            {COMPUTERS.map((c) => (
              <button
                key={c.name}
                type="button"
                className={shell.spaceItem}
                data-active={c.active || undefined}
              >
                <span className={s.pcIcon} data-state={c.state}>
                  <Monitor size={20} />
                  <i />
                </span>
                <div className={shell.actionCopy}>
                  <strong>{c.name}</strong>
                  <small>{c.detail}</small>
                </div>
                {c.active && (
                  <span className={s.currentTag}>
                    <CheckCircle2 size={14} />
                    当前连接
                  </span>
                )}
              </button>
            ))}
          </div>
          <p className={s.sheetNote}>
            <Lock size={13} />
            连接已加密
          </p>
          <div className={shell.spaceActions}>
            <button type="button">
              <RefreshCw size={15} />
              重新查找
            </button>
            <button type="button">
              <ScanLine size={15} />
              扫码添加电脑
            </button>
          </div>
        </Sheet>
      }
    />
  );
}

function EmptyScreen() {
  return (
    <MainShell status="未连接电脑" tone="off" actions={false}>
      <div className={s.stateCard}>
        <span className={s.stateIcon}>
          <Monitor size={28} />
        </span>
        <strong>还没找到你的电脑</strong>
        <ol className={s.steps}>
          <li>在电脑的 Oteam 里打开「设置 › 远程访问」</li>
          <li>打开「允许我的其他设备连接」，再点「添加手机」扫码</li>
        </ol>
        <button type="button" className={s.primaryBtn}>
          <RefreshCw size={16} />
          重新查找
        </button>
        <button type="button" className={s.outlineBtn}>
          <ScanLine size={16} />
          扫码添加电脑
        </button>
      </div>
    </MainShell>
  );
}

const STREAM_TEXT =
  "会话页的四个状态已经对齐：运行中、等你回答、已完成、出错。接下来把消息列表改成按工作区分组，并给正在运行的会话加上实时进度…";

function useTyping(text: string, active: boolean) {
  const [n, setN] = useState(active ? 24 : text.length);
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(
      () => setN((v) => (v >= text.length ? 24 : v + 1)),
      70,
    );
    return () => window.clearInterval(id);
  }, [active, text]);
  return text.slice(0, n);
}

function SessionScreen({
  mode,
  animate,
}: {
  mode: "live" | "stopping" | "reconnect";
  animate: boolean;
}) {
  const typed = useTyping(STREAM_TEXT, animate && mode === "live");
  const status =
    mode === "reconnect"
      ? "正在重新连接… 上次同步 21:20"
      : `${COMPUTER} · 已连接`;
  return (
    <div className={shell.detailShell}>
      <header className={shell.detailHeader}>
        <button type="button" className={shell.iconBtn} aria-label="返回">
          <ArrowLeft size={20} />
        </button>
        <div className={shell.detailTitleBox}>
          <strong>对齐安卓端会话页</strong>
          <span className={s.statusLine} data-tone={mode === "reconnect" ? "warn" : "online"}>
            {status}
          </span>
        </div>
        <button type="button" className={s.wsBtn}>
          <FolderOpen size={16} />
          工作区
        </button>
      </header>
      {mode === "reconnect" && (
        <div className={s.topBanner} data-tone="warn">
          <WifiOff size={15} />
          连接已断开，连上后会自动补齐内容
        </div>
      )}
      <div className={extra.chatScroll}>
        <div className={extra.turnWrap} data-role="user">
          <div className={extra.bubble} data-role="user">
            把会话页的状态和桌面端对齐，再整理一下列表
          </div>
        </div>
        <div className={extra.turnWrap} data-role="assistant">
          <span className={extra.turnIdentity}>Codex · gpt-6.2-astra · high</span>
          <div className={extra.bubble} data-role="assistant">
            <div className={s.stepRow}>
              <span>
                <FileText size={12} />
                读取 3 个文件
              </span>
              <span>
                <Pencil size={12} />
                修改 MobileShell.tsx
              </span>
            </div>
            {mode === "live" ? typed : STREAM_TEXT.slice(0, 58)}
            {mode === "live" && <span className={s.caret} />}
          </div>
        </div>
        {mode === "reconnect" && (
          <div className={extra.turnWrap} data-role="user">
            <div className={extra.bubble} data-role="user" data-queued="true">
              列表先按最近排序
            </div>
            <span className={s.queuedTag}>
              <Clock3 size={12} />
              未送达，连上后自动发送
            </span>
          </div>
        )}
      </div>
      <div className={extra.composerBar}>
        <div className={extra.composerMeta}>
          <span>Codex · gpt-6.2-astra · high</span>
          {mode === "stopping" ? (
            <span className={s.stateChip} data-tone="warn">
              <Loader2 size={12} className={s.spin} />
              停止待确认 · 正在等电脑确认
            </span>
          ) : mode === "reconnect" ? (
            <button type="button" className={extra.dangerSmallBtn} disabled>
              <Square size={12} />
              连上后可停止
            </button>
          ) : (
            <button type="button" className={extra.dangerSmallBtn}>
              <Square size={12} />
              停止运行
            </button>
          )}
        </div>
        <div className={extra.composerRow}>
          <textarea rows={1} placeholder="输入消息" readOnly />
          <button type="button" className={s.sendBtn} aria-label="发送">
            <Send size={17} />
          </button>
        </div>
      </div>
    </div>
  );
}

function AsleepScreen() {
  return (
    <MainShell status={`${COMPUTER} · 已休眠`} tone="off">
      <div className={s.stateCard}>
        <span className={s.stateIcon} data-tone="muted">
          <Moon size={28} />
        </span>
        <strong>{COMPUTER} 已休眠</strong>
        <p>请唤醒电脑，手机会自动连上。</p>
        <p className={s.subNote}>
          想让电脑一直可以连？在电脑的 Oteam「设置 › 远程访问」里打开「保持电脑唤醒」。
        </p>
        <button type="button" className={s.outlineBtn}>
          <Monitor size={16} />
          换一台电脑
        </button>
      </div>
    </MainShell>
  );
}

function MoreScreen() {
  const items: [ReactNode, string, boolean?, number?][] = [
    [<Plus size={22} />, "发布任务"],
    [<ShieldCheck size={22} />, "待我审批", false, 1],
    [<Monitor size={22} />, "我的电脑"],
    [<Smartphone size={22} />, "这台手机"],
    [<Bell size={22} />, "通知"],
    [<Moon size={22} />, "深色模式"],
    [<LogOut size={22} />, "退出登录", true],
  ];
  return (
    <MainShell
      nav="more"
      overlay={
        <Sheet title="更多">
          <div className={shell.moreGrid}>
            {items.map(([icon, label, danger, count]) => (
              <button key={label} type="button">
                <span
                  className={`${shell.gridIcon} ${s.gridIconWrap}`}
                  data-danger={danger || undefined}
                >
                  {icon}
                  {count ? <em className={s.countBadge}>{count}</em> : null}
                </span>
                <span>{label}</span>
              </button>
            ))}
          </div>
        </Sheet>
      }
    />
  );
}

function DeviceScreen() {
  const rows: [string, string][] = [
    ["名称", "我的 Android 手机"],
    ["连接方式", "扫码添加 · 加密连接"],
    ["当前电脑", COMPUTER],
  ];
  return (
    <div className={shell.detailShell}>
      <header className={shell.detailHeader}>
        <button type="button" className={shell.iconBtn} aria-label="返回">
          <ArrowLeft size={20} />
        </button>
        <div className={shell.detailTitleBox}>
          <strong>这台手机</strong>
        </div>
        <span style={{ width: 38 }} />
      </header>
      <div className={s.pageBody}>
        <div className={s.infoCard}>
          {rows.map(([k, v]) => (
            <div key={k} className={s.infoRow}>
              <span>{k}</span>
              <strong>{v}</strong>
            </div>
          ))}
        </div>
        <div className={extra.noticeBanner}>
          <ShieldCheck size={15} />
          <span>
            在电脑的 Oteam「设置 › 远程访问」里可以移除这台手机，连接会立即断开。
          </span>
        </div>
        <button type="button" className={s.dangerBtn}>
          <LogOut size={16} />
          退出登录
        </button>
      </div>
    </div>
  );
}

function Screen({ id, animate }: { id: ScreenId; animate: boolean }) {
  switch (id) {
    case "login":
      return <LoginScreen />;
    case "scan":
      return <ScanScreen />;
    case "computers":
      return <ComputersScreen />;
    case "empty":
      return <EmptyScreen />;
    case "live":
    case "stopping":
    case "reconnect":
      return <SessionScreen mode={id} animate={animate} />;
    case "asleep":
      return <AsleepScreen />;
    case "more":
      return <MoreScreen />;
    case "device":
      return <DeviceScreen />;
  }
}

export default function RemotePreview() {
  const params = new URLSearchParams(window.location.search);
  const screen = params.get("screen") as ScreenId | null;
  const dark = params.get("theme") === "dark";
  const animate = params.get("still") !== "1";

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);

  if (screen && SCREENS.some((x) => x.id === screen)) {
    return <Screen id={screen} animate={animate} />;
  }
  return (
    <div className={s.gallery}>
      <header className={s.galleryHead}>
        <h1>手机远程协同 · 视觉原型</h1>
        <p>
          共 {SCREENS.length} 个画面。点画面标题可以单独打开；
          <a href={`?preview=remote${dark ? "" : "&theme=dark"}`}>
            {dark ? "看浅色" : "看深色"}
          </a>
        </p>
      </header>
      <div className={s.grid}>
        {SCREENS.map((x, i) => (
          <figure key={x.id} className={s.frameWrap}>
            <figcaption>
              <a href={`?preview=remote&screen=${x.id}${dark ? "&theme=dark" : ""}`}>
                {i + 1}. {x.title}
              </a>
              <small>{x.note}</small>
            </figcaption>
            <div className={s.phone}>
              <Screen id={x.id} animate={animate} />
            </div>
          </figure>
        ))}
      </div>
    </div>
  );
}
