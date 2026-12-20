import React, { useId } from "react";

/** The pixel S used by the installed Windows app. */
export function RelayMark() {
  return <svg className="relay-mark" width="21" height="21" viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" rx="8" fill="#91e2c4"/>
    <path fill="#102e26" fillRule="evenodd" d="M12 6H24V10H12V14H20L24 18V22L20 26H8V22H20V18H12L8 14V10Z"/>
  </svg>;
}

/** A folder, a working copy and its terminal, drawn using the current theme. */
export function ProjectArt() {
  const id = useId();
  const fill = (name: string) => `url(#${id}-${name})`;
  return <svg className="relay-art" viewBox="0 0 340 202" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id={id+"-front"} x2=".68" y2="1">
        <stop stopColor="#b4f8dc"/><stop offset="1" stopColor="#41b894"/>
      </linearGradient>
      <linearGradient id={id+"-back"} x2=".8" y2=".6">
        <stop stopColor="#54cda6"/><stop offset="1" stopColor="#187c69"/>
      </linearGradient>
      <linearGradient id={id+"-paper"} x2=".3" y2="1">
        <stop stopColor="#fff"/><stop offset="1" stopColor="#bbe2d7"/>
      </linearGradient>
      <pattern id={id+"-dots"} width="14" height="14" patternUnits="userSpaceOnUse">
        <circle cx="2" cy="2" r="1.1" fill="currentColor"/>
      </pattern>
      <radialGradient id={id+"-fade"}>
        <stop stopColor="white"/><stop offset="1" stopColor="white" stopOpacity="0"/>
      </radialGradient>
      <mask id={id+"-field"}><ellipse cx="170" cy="104" rx="178" ry="110" fill={fill("fade")}/></mask>
    </defs>
    <rect width="340" height="202" fill={fill("dots")} opacity=".55" mask={fill("field")}/>
    <g stroke="currentColor" strokeWidth="1.3" strokeDasharray="4 5" opacity=".5">
      <path d="M36 94h40l39 40h107l51-51h35M51 145h33l32-32M235 125l32 32h27"/>
    </g>
    <g transform="rotate(-9 168 105)" strokeLinejoin="round">
      <path d="M89 63q0-9 9-9h36l16 16h78q8 0 8 9v70q0 11-11 11H99q-10 0-10-10z" fill={fill("back")} stroke="#298770"/>
      <rect x="106" y="48" width="112" height="92" rx="7" fill="#a6dacc" stroke="#579f89" transform="rotate(-6 162 94)"/>
      <g transform="rotate(8 166 92)">
        <rect x="112" y="41" width="108" height="101" rx="7" fill={fill("paper")} stroke="#74baa4"/>
        <g stroke="#89b9af" strokeWidth="3" strokeLinecap="round">
          <path d="M126 55h24M126 65h52M126 75h67"/>
        </g>
      </g>
      <path d="M89 149l10-52q1-7 10-7h41l16-11h76q8 0 6 9l-12 64q-1 8-11 8H99q-11 0-10-11z" fill={fill("front")} stroke="#349c7f"/>
      <path d="M100 97q2-6 9-6h41l16-11h76q6 0 5 6" stroke="#d8fff2" strokeWidth="2"/>
      <path d="M169 104l-18 17 18 17m10-34 18 17-18 17" stroke="#237a63" strokeWidth="4" strokeLinecap="round"/>
    </g>
    <g transform="rotate(8 231 139)">
      <rect x="205" y="117" width="60" height="46" rx="9" fill="#132e28" stroke="#609185"/>
      <path d="M218 132l8 8-8 8m15 0h15" stroke="#a2f3d6" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"/>
    </g>
    <path d="M258 29v24m-12-12h24M63 61v14m-7-7h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
    <circle cx="75" cy="145" r="4" stroke="currentColor" strokeWidth="2"/>
    <circle cx="284" cy="82" r="3" fill="currentColor"/>
  </svg>;
}
