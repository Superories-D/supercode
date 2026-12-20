import {promises as fs} from "node:fs";
import os from "node:os";
import path from "node:path";
import {expect,it} from "vitest";
import {Store} from "../src/core/store";
import {pickAccount,reconcileModelQuotaFailures} from "../src/core/quota";
import {recordProviderOutcome} from "../src/core/provider-routing";
import {providerBucket,type Provider} from "../src/shared/providers";
import type {Account,Job,Quota} from "../src/shared/types";

it.each<Provider>(["codex","gemini"])("%s preserves A/B/C model-specific priority across exhaustion, restart and recovery",async(provider)=>{
  const now=Date.now(),root=await fs.mkdtemp(path.join(os.tmpdir(),"relay-model-priority-"));
  try {
    const store=new Store(root);await store.load();
    const quota=(bucket:string):Quota=>({limitId:bucket,observedAt:now,reached:false,
      primary:{usedPercent:40,windowDurationMins:300,resetsAt:now+3600000},secondary:null});
    const accounts:Account[]=["A","B","C"].map(id=>({id,provider,identity:id,label:id,email:`${id}@example.test`,
      plan:"test",enabled:true,status:"ready",blockedUntil:null,failureCount:0,
      modelAccess:{ids:["X","Y"],observedAt:now,complete:true},
      quotas:Object.fromEntries(["X","Y"].map(model=>{const key=providerBucket(provider,model);return [key,quota(key)];}))}));
    store.data.accounts=accounts;store.data.cursor=2;
    store.data.preferredAccounts={[providerBucket(provider,"X")]:"C"};
    const choose=(model:string)=>pickAccount(store.data.accounts,store.data.cursor,providerBucket(provider,model),now,"smart",model,"C")?.account.id;
    const exhaust=(id:string,model:string)=>recordProviderOutcome(store.data.accounts.find(a=>a.id===id)!,
      {provider,model,bucket:providerBucket(provider,model)} as Job,{kind:"quota"},now);
    expect(choose("X")).toBe("A");expect(choose("Y")).toBe("A");
    exhaust("A","X");expect(choose("X")).toBe("B");expect(choose("Y")).toBe("A");
    exhaust("B","X");expect(choose("X")).toBe("C");expect(choose("Y")).toBe("A");
    exhaust("C","X");expect(choose("X")).toBeUndefined();expect(choose("Y")).toBe("A");
    exhaust("A","Y");expect(choose("Y")).toBe("B");
    await store.save();const reloaded=new Store(root);await reloaded.load();store.data.accounts=reloaded.data.accounts;
    expect(choose("X")).toBeUndefined();expect(choose("Y")).toBe("B");
    const a=store.data.accounts[0],key=providerBucket(provider,"X"),fresh={...quota(key),observedAt:now+1,
      primary:{usedPercent:0,windowDurationMins:300,resetsAt:now+7200000}};
    a.quotas[key]=fresh;
    reconcileModelQuotaFailures(a,`${provider}:`,modelKey=>provider==="codex"?fresh:a.quotas[modelKey],now+1);
    const recovered=pickAccount(store.data.accounts,2,key,now+1,"roundRobin","X","C");
    expect(recovered?.account.id).toBe("A");expect(store.data.accounts.map(a=>a.id)).toEqual(["A","B","C"]);
    expect(store.data.cursor).toBe(2); // Selection never mutates the legacy global cursor.
  } finally {await fs.rm(root,{recursive:true,force:true});}
});
