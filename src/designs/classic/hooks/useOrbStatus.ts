import { useEffect, useState } from 'react';
import { projectOrb, subscribeBridge, type Bridge } from '../telemetry';
export function useOrbStatus(selectedSource?:string) {
  const [frame,setFrame]=useState<{bridge:Bridge|null;receivedAt:number}>({bridge:null,receivedAt:0});
  const [now,setNow]=useState(Date.now());
  useEffect(()=>subscribeBridge(window,(bridge,receivedAt)=>setFrame({bridge,receivedAt})),[]);
  useEffect(()=>{const id=window.setInterval(()=>setNow(Date.now()),1000);return ()=>window.clearInterval(id);},[]);
  return { ...projectOrb(frame.bridge,frame.receivedAt,now,selectedSource), bridge:frame.bridge };
}
