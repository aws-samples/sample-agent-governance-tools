"use client";
import useSWR from "swr";
import {useTranslations} from "next-intl";
import {getAgentMonitoringFleet} from "@/lib/api/monitoring";
export function AgentMonitoringClient() {
 const t = useTranslations("admin.minimal");
 const {data,error,isLoading,isValidating,mutate} = useSWR("deployment-status", getAgentMonitoringFleet, {shouldRetryOnError:false, revalidateOnFocus:false});
 return <section className="space-y-4"><h1 className="text-2xl font-bold">{t("monitoring")}</h1><p>{t("observedNote")}</p>
  <button className="rounded border px-3 py-2" disabled={isValidating} onClick={() => void mutate()}>{t("refresh")}</button>
  {isLoading ? <p>{t("loading")}</p> : error ? <p role="alert">{t("error")}</p> : <>
   {data?.truncated && <p role="status">{t("truncated")}</p>}
   <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{["name","version","status","phase","reconciliation"].map(key => <th className="p-3" key={key}>{t(key)}</th>)}</tr></thead>
   <tbody>{data?.agents.map(a => <tr className="border-t" key={a.record_id}><td className="p-3">{a.name}</td><td className="p-3">{a.version}</td><td className="p-3">{a.registry_status}</td><td className="p-3">{a.deployment.phase || t("unknown")}</td><td className="p-3">{t(a.reconciliation.verdict)}{a.reconciliation.reason && ` (${a.reconciliation.reason})`}</td></tr>)}</tbody></table></div>
   {data?.agents.length === 0 && <p>{t("empty")}</p>}
  </>}
 </section>;
}
