import { promises as fs } from "node:fs";
import path from "node:path";
import { atomicWrite } from "../core/store";
export type Bounds = {x:number;y:number;width:number;height:number};
function validBounds(value: unknown): value is Bounds {
  if (!value || typeof value !== "object") return false;
  const bounds = value as Bounds;
  return [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) &&
    bounds.width > 0 && bounds.height > 0 && bounds.width <= 100_000 && bounds.height <= 100_000 &&
    Math.abs(bounds.x) <= 10_000_000 && Math.abs(bounds.y) <= 10_000_000;
}
export function fitWindow(saved: unknown, displays: Bounds[], minimum = { width: 600, height: 400 }): Bounds & {maximized:boolean} {
  const usable = displays.filter(validBounds);
  const fallback = usable[0] || {x:0,y:0,width:1280,height:860};
  const valid = validBounds(saved), value = valid ? saved : fallback;
  let area = fallback, overlap = 0;
  if (valid) for (const display of usable) {
    const intersection = Math.max(0, Math.min(value.x + value.width, display.x + display.width) - Math.max(value.x, display.x)) *
      Math.max(0, Math.min(value.y + value.height, display.y + display.height) - Math.max(value.y, display.y));
    // A one-pixel overlap with the primary monitor must not steal a window
    // predominantly located on another display after a DPI/work-area change.
    if (intersection > overlap) { area = display; overlap = intersection; }
  }
  const width=Math.round(Math.min(area.width,Math.max(minimum.width,valid?value.width:1280)));
  const height=Math.round(Math.min(area.height,Math.max(minimum.height,valid?value.height:860)));
  return {width,height,x:Math.round(Math.max(area.x,Math.min(valid?value.x:area.x+(area.width-width)/2,area.x+area.width-width))),y:Math.round(Math.max(area.y,Math.min(valid?value.y:area.y+(area.height-height)/2,area.y+area.height-height))),maximized:valid && (saved as Bounds & {maximized?:boolean}).maximized===true};
}
export class WindowPlacement {
  private chain:Promise<unknown>=Promise.resolve();
  constructor(private root:string){}
  async read(displays:Bounds[],minimum?:{width:number;height:number}) {
    let saved:unknown;
    try { const file=path.join(this.root,"window-placement.json"); if((await fs.stat(file)).size<4096) saved=JSON.parse(await fs.readFile(file,"utf8")); } catch {}
    return fitWindow(saved,displays,minimum);
  }
  save(bounds:Bounds,maximized:boolean) {
    const text=JSON.stringify({...bounds,maximized});
    const task=this.chain.catch(()=>{}).then(()=>atomicWrite(path.join(this.root,"window-placement.json"),text));
    this.chain=task; return task;
  }
  // A failed geometry save is already reported by the window listener. It must
  // not make every later safe-exit attempt replay the same noncritical failure.
  drain() { return this.chain.then(() => {}, () => {}); }
}
