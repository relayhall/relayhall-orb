import type { HostTheme } from '../core/bridgeClient';
import type { OrbDesignSpec, ParsedSvgMark, ResolvedDesign } from './types';

export const HOST_THEMES: readonly HostTheme[];
export const STAGE_COLORS: Record<HostTheme, string>;
export const PUBLISHED_TOKENS: Record<string, Record<HostTheme, string>>;

export function parseHex(hex: string): [number, number, number] | null;
export function relativeLuminance(rgb: [number, number, number]): number;
export function contrastRatio(hexA: string, hexB: string): number;
export function resolveColorSpec(colorSpec: string, theme: HostTheme): string | null;
export function countPathCommands(d: string): number;
export function parseAndValidateSvg(svgText: string): ParsedSvgMark;
export function parseTransformList(transforms: string[]): [number, number, number, number, number, number];
export function flattenPathToPolygons(d: string, mat?: [number, number, number, number, number, number]): Array<Array<[number, number]>>;
export function computeTileCoverage(parsedSvg: ParsedSvgMark, size?: number): number;
export function validateDesignSpec(spec: unknown): OrbDesignSpec;
export function validateDesignBundle(spec: unknown, svgText: string): ResolvedDesign & { coverage: number };
