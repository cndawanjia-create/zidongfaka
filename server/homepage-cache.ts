import { resolveRequestLocale } from "@/lib/i18n/locale";

// 首页公开 HTML 的边缘缓存：只缓存匿名访问的裸首页（GET /，无查询参数），
// 价格 / 库存最多延迟 60 秒才更新。登录用户、后台和接口请求一律不缓存。
export const HOMEPAGE_CACHE_TTL_MS = 60_000;
const HOMEPAGE_CACHE_TIMESTAMP_HEADER = "x-yy-cached-at";

// better-auth 的会话 cookie（生产环境会带 __Secure- 前缀，
// cookieCache 开启时还会多一个 session_data），名字里都包含下面标记。
const SESSION_COOKIE_MARKERS = ["better-auth.session_token", "better-auth.session_data"];

function hasSessionCookie(cookieHeader: string | null): boolean {
  if (!cookieHeader) return false;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    const name = (separator === -1 ? part : part.slice(0, separator)).trim();
    if (SESSION_COOKIE_MARKERS.some((marker) => name.includes(marker))) return true;
  }
  return false;
}

export function isAnonymousHomepageRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.pathname !== "/" || url.search) return false;
  // 登录用户看到的首页导航不同（账号菜单），绝不能吃匿名缓存。
  return !hasSessionCookie(request.headers.get("cookie"));
}

// 缓存键只按语言区分：首页渲染只随 locale 变化（cookie 里的
// storefront-locale 优先，其次 Accept-Language），其余内容对匿名用户都一样。
// 键用的是一段合成路径，不会和真实路由冲突，也不会被实际请求到。
export function homepageCacheKey(request: Request): Request {
  const url = new URL(request.url);
  const locale = resolveRequestLocale({
    cookie: request.headers.get("cookie"),
    acceptLanguage: request.headers.get("accept-language"),
  });
  return new Request(`${url.origin}/__yy-homepage-cache?locale=${locale}`, { method: "GET" });
}

export function homepageCacheTimestampHeader(): string {
  return HOMEPAGE_CACHE_TIMESTAMP_HEADER;
}
