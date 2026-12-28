import { z } from 'zod';
import type { EngineConfig, JurisdictionId, SensitivityProfileId } from './types.ts';

export const RiskTierSchema = z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);

export const JurisdictionIdSchema = z.enum([
  'US_FINCEN',
  'EU_AMLD',
  'UK_FCA',
  'FATF_GLOBAL',
]);

export const SensitivityProfileIdSchema = z.enum([
  'CONSERVATIVE',
  'STANDARD',
  'AGGRESSIVE',
]);

export const TierThresholdsSchema = z
  .object({
    critical: z.number().min(1).max(100),
    high: z.number().min(1).max(100),
    medium: z.number().min(1).max(100),
  })
  .refine((t) => t.critical > t.high && t.high > t.medium, {
    message: 'Tier thresholds must satisfy critical > high > medium',
  });

export const EngineConfigSchema = z.object({
  jurisdiction: JurisdictionIdSchema,
  profile: SensitivityProfileIdSchema,
  enableIsolationForest: z.boolean(),
  isolationForestWeightCap: z.number().min(0).max(0.5),
  isolationForestQuantile: z.number().min(0.85).max(0.999),
  tierThresholds: TierThresholdsSchema,
  ruleOverrides: z
    .record(
      z.string(),
      z.object({
        enabled: z.boolean().optional(),
        weight: z.number().min(0.01).max(0.99).optional(),
        params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
      })
    )
    .optional(),
  fxRates: z.record(z.string(), z.number().positive()).optional(),
  seed: z.number().int(),
});

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  jurisdiction: 'US_FINCEN',
  profile: 'STANDARD',
  enableIsolationForest: true,
  isolationForestWeightCap: 0.25,
  isolationForestQuantile: 0.97,
  tierThresholds: {
    critical: 85,
    high: 60,
    medium: 35,
  },
  seed: 42,
};

export function createEngineConfig(overrides?: Partial<EngineConfig>): EngineConfig {
  const merged: EngineConfig = {
    ...DEFAULT_ENGINE_CONFIG,
    ...overrides,
    tierThresholds: {
      ...DEFAULT_ENGINE_CONFIG.tierThresholds,
      ...(overrides?.tierThresholds ?? {}),
    },
  };
  EngineConfigSchema.parse(merged);
  return merged;
}

export function getProfileWeightMultiplier(profile: SensitivityProfileId): number {
  switch (profile) {
    case 'CONSERVATIVE':
      return 0.85;
    case 'AGGRESSIVE':
      return 1.15;
    case 'STANDARD':
    default:
      return 1.0;
  }
}

export function getProfileThresholdScale(profile: SensitivityProfileId): number {
  // Aggressive lowers rule amount/count thresholds slightly to catch borderline patterns;
  // Conservative raises rule amount/count thresholds slightly to reduce alert volume.
  switch (profile) {
    case 'CONSERVATIVE':
      return 1.2;
    case 'AGGRESSIVE':
      return 0.85;
    case 'STANDARD':
    default:
      return 1.0;
  }
}

export const SUPPORTED_JURISDICTIONS: readonly JurisdictionId[] = [
  'US_FINCEN',
  'EU_AMLD',
  'UK_FCA',
  'FATF_GLOBAL',
];
