import type { HostTheme } from '../core/bridgeClient';

export interface OrbThemePalette {
  particles: string[];
  mark: string;
  bloom?: boolean;
}

export interface OrbDesignSpec {
  format: 'rh.orb.design/1';
  id: string;
  label: string;
  markAlt: string;
  licence?: string;
  palette: Record<HostTheme, OrbThemePalette>;
  motion: {
    nebula: 'spiral' | 'cloud';
    morphMs: number;
    markFit: number;
  };
}

export interface ParsedSvgShape {
  tag: 'path' | 'rect' | 'circle' | 'ellipse' | 'polygon' | 'polyline';
  pathData: string;
  transforms: string[];
  opacity: number;
}

export interface ParsedSvgMark {
  viewBox: [number, number, number, number];
  shapes: ParsedSvgShape[];
}

export interface ResolvedDesign extends OrbDesignSpec {
  svg: ParsedSvgMark;
}
