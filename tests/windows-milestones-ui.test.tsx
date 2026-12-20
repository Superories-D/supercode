import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach,expect,it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { WindowsMilestones,MilestoneReadiness } from "../src/renderer/WindowsMilestones";
import { WindowsPackageReview } from "../src/renderer/WindowsPackageReview";
import { windowsMilestonesEnglish,windowsMilestonesJapanese } from "../src/renderer/locales/windows-milestones";
import { windowsProjectProfileSchema } from "../src/shared/windows-workbench";
import { packageEntrySchema,packageManifestSchema } from "../src/shared/windows-packages";
import { setLanguage } from "../src/renderer/i18n";
const hash="a".repeat(64),projectId=randomUUID(),project=windowsProjectProfileSchema.parse({id:projectId,revision:1,createdAt:1,updatedAt:1,name:"Release project",cwd:"C:\\private\\project"});
afterEach(()=>setLanguage("zh-CN"));
it("requires explicit goal selection and keeps seal confirmation behind a verified preview",()=>{
 const html=renderToStaticMarkup(<WindowsMilestones project={project} items={[]} call={async()=>{throw Error("No IPC while rendering");}} onOpenItem={()=>{}}/>);
 expect(html).toContain('data-testid="windows-milestones"');expect(html).toContain("明确选定目标与固定交付版本");expect(html).toContain("未选定的目标不会被声称已发布");expect(html).toContain('data-testid="milestone-save"');expect(html).not.toContain('data-testid="milestone-seal-confirm"');expect(html).not.toContain(project.cwd);
});
it("shows unresolved and invalid members without replacing them with ready members",()=>{
 const html=renderToStaticMarkup(<MilestoneReadiness readiness={{id:randomUUID(),revision:1,ready:false,checkedAt:1,fingerprint:hash,files:4,bytes:20,members:[{workId:randomUUID(),title:"<Application>",status:"ready",manifestSha256:hash},{workId:randomUUID(),title:"Guide",status:"missing",issue:"尚未选择此目标的已封存交付版本"},{workId:randomUUID(),title:"Installer",status:"invalid",issue:"里程碑成员文件清单不完整"}]}} onOpenItem={()=>{}}/>);
 expect(html).toContain("发布前仍有成员需要处理");expect(html).toContain("缺少固定版本");expect(html).toContain("成员核验失败");expect(html).toContain("&lt;Application&gt;");expect(html).not.toContain("<Application>");expect(html).toContain(hash);expect((html.match(/<article/g)||[])).toHaveLength(3);
});
it("discloses the exact package inventory but never renders an unpreviewed export confirmation",()=>{
 const id=randomUUID(),manifest=packageManifestSchema.parse({format:"codex-relay-sealed-package",version:1,kind:"milestone",id,projectId,ownerId:randomUUID(),title:"Release",createdAt:1,payload:{},files:[{path:"delivery/file.txt",bytes:12,sha256:hash}],totalBytes:12});
 const entry=packageEntrySchema.parse({id,requestId:randomUUID(),intentFingerprint:hash,projectId,ownerId:manifest.ownerId,title:"Release",createdAt:1,status:"ready",manifestSha256:hash,files:[{path:"manifest.json",bytes:1,sha256:hash},{path:"README.md",bytes:1,sha256:hash},{path:"SHA256SUMS.txt",bytes:1,sha256:hash},...manifest.files],totalBytes:15});
 const html=renderToStaticMarkup(<WindowsPackageReview namespace="windows.milestones" call={async()=>{throw Error("No export while rendering");}} entry={entry} manifest={manifest}/>);
 expect(html).toContain("delivery/file.txt");expect(html).toContain(hash);expect(html).toContain('data-testid="package-export-preview"');expect(html).not.toContain('data-testid="package-export-confirm"');expect(html).toContain("复核封存完整性");
});
it("covers every fixed milestone and shared package phrase in both locales with unchanged placeholders",()=>{
 for(const file of ["src/renderer/WindowsMilestones.tsx","src/renderer/WindowsPackageReview.tsx","src/main/windows-milestones.ts","src/main/windows-package-store.ts","src/shared/windows-milestones.ts","src/shared/windows-packages.ts"]){
  const source=readFileSync(file,"utf8"),phrases=[...source.matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match=>match[1]);
  for(const phrase of phrases){expect(windowsMilestonesEnglish[phrase],`${file}: ${phrase}`).toBeTruthy();expect(windowsMilestonesJapanese[phrase],phrase).toBeTruthy();}
 }
 expect(Object.keys(windowsMilestonesEnglish).sort()).toEqual(Object.keys(windowsMilestonesJapanese).sort());
 for(const [key,value] of Object.entries(windowsMilestonesEnglish)){expect((value.match(/\{\w+\}/g)||[]).sort(),key).toEqual((key.match(/\{\w+\}/g)||[]).sort());expect((windowsMilestonesJapanese[key].match(/\{\w+\}/g)||[]).sort(),key).toEqual((key.match(/\{\w+\}/g)||[]).sort());}
});
it("uses actual application colors with scoped light and keyboard/high-contrast treatments",()=>{
 for(const file of ["src/renderer/windows-milestones.css","src/renderer/windows-packages.css"]){const css=readFileSync(file,"utf8");expect(css).not.toMatch(/var\(--(?:bg-input|bg-elevated|border|text-muted)/);expect(css).toContain("data-color-scheme");expect(css).toContain(":focus-visible");expect(css).toContain("forced-colors");}
});
