import { execFileSync } from "node:child_process";
import { summarizeBilling } from "./usage-summary.js";

const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) throw new Error("CLOUDFLARE_API_TOKEN is required");

const cf = (...args) => JSON.parse(execFileSync("cf", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
const identity = cf("auth", "whoami");
const requested = process.env.CLOUDFLARE_ACCOUNT_ID;
const accounts = requested ? identity.accounts.filter((account) => account.id === requested) : identity.accounts;
if (accounts.length !== 1) throw new Error("Select exactly one account with CLOUDFLARE_ACCOUNT_ID");
const account = accounts[0].id;
const subscriptions = cf("accounts", "subscriptions", "get");
const r2 = subscriptions.filter((item) => item.rate_plan?.id === "r2_paid");
if (r2.length !== 1) throw new Error("Unable to identify one R2 billing period");
const periodStart = r2[0].current_period_start;
const billing = summarizeBilling(cf("billing", "usage", "get-v1"), periodStart);
const now = new Date();
const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
const query = `query($account:String!, $day:Time!, $period:Time!, $end:Time!) {
  viewer {
    accounts(filter:{accountTag:$account}) {
      workersInvocationsAdaptive(limit:1,filter:{datetime_geq:$day,datetime_leq:$end}) {
        sum { requests errors }
      }
      durableObjectsInvocationsAdaptiveGroups(limit:1,filter:{datetime_geq:$day,datetime_leq:$end}) {
        sum { requests }
      }
      r2OperationsAdaptiveGroups(limit:10000,filter:{datetime_geq:$period,datetime_leq:$end}) {
        sum { requests }
        dimensions { actionType }
      }
    }
  }
}`;
const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({ query, variables: { account, day: today, period: periodStart, end: now.toISOString() } }),
});
if (!response.ok) throw new Error(`Analytics API HTTP ${response.status}`);
const data = await response.json();
if (data.errors?.length || data.data?.viewer?.accounts?.length !== 1) {
  throw new Error(`Analytics query failed: ${JSON.stringify(data.errors ?? [])}`);
}
const analytics = data.data.viewer.accounts[0];
console.log(JSON.stringify({
  checkedAt: now.toISOString(),
  billing,
  analytics: { from: today, r2From: periodStart, ...analytics },
  caveats: [
    "Billing and analytics may be delayed; adaptive datasets may be sampled.",
    "Analytics are not guaranteed to equal billable usage or an exact remaining quota.",
    "A missing billing metric does not establish zero usage.",
  ],
}, null, 2));
