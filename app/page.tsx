import { redirect } from "next/navigation"

export const dynamic = "force-dynamic"

const DJ_LANDING_PAGE_UNTIL = new Date("2026-12-31T00:00:00+02:00")

export default function Page() {
  redirect(Date.now() < DJ_LANDING_PAGE_UNTIL.getTime() ? "/dj.html" : "/index.html")
}
