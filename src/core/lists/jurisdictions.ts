import type { JurisdictionConfig, JurisdictionId } from '../types.ts';

export const JURISDICTIONS: Record<JurisdictionId, JurisdictionConfig> = {
  US_FINCEN: {
    id: 'US_FINCEN',
    name: 'United States (FinCEN / BSA)',
    currency: 'USD',
    ctrThresholdUsd: 10_000,
    travelRuleUsd: 3_000,
    highValueWireUsd: 50_000,
    p2pSingleThresholdUsd: 5_000,
    p2pWindow7dThresholdUsd: 15_000,
    description:
      'US Bank Secrecy Act thresholds: $10,000 Currency Transaction Report (CTR) aggregation, $3,000 Funds Travel Rule, and enhanced review for high-value wires to unverified counterparties.',
    regulatoryCitation:
      '31 CFR § 1010.311 (CTR), 31 CFR § 1010.410(f) (Travel Rule), 31 U.S.C. § 5324 (Structuring Prohibition)',
  },
  EU_AMLD: {
    id: 'EU_AMLD',
    name: 'European Union (AMLD6 / TFR)',
    currency: 'EUR',
    ctrThresholdUsd: 10_800,
    travelRuleUsd: 1_080,
    highValueWireUsd: 54_000,
    p2pSingleThresholdUsd: 5_400,
    p2pWindow7dThresholdUsd: 16_200,
    description:
      'EU AML framework thresholds (converted at Dec 2026 FX snapshot ~1.08 USD/EUR): €10,000 cash threshold and €1,000 crypto-asset Transfer of Funds Regulation (TFR) originator/beneficiary threshold.',
    regulatoryCitation:
      'EU Directive 2015/849 & AMLR (EU) 2024/1624 (€10,000 cash limit), Regulation (EU) 2023/1113 (TFR)',
  },
  UK_FCA: {
    id: 'UK_FCA',
    name: 'United Kingdom (FCA / MLR 2017)',
    currency: 'GBP',
    ctrThresholdUsd: 12_700,
    travelRuleUsd: 1_270,
    highValueWireUsd: 63_500,
    p2pSingleThresholdUsd: 6_350,
    p2pWindow7dThresholdUsd: 19_050,
    description:
      'UK Money Laundering Regulations thresholds (converted at Dec 2026 FX snapshot ~1.27 USD/GBP): £10,000 high-value dealer/cash threshold and £1,000 equivalent cryptoasset Travel Rule threshold.',
    regulatoryCitation:
      'UK MLR 2017 (SI 2017/692, Reg. 14 & Part 7A Cryptoasset Travel Rule), Proceeds of Crime Act 2002',
  },
  FATF_GLOBAL: {
    id: 'FATF_GLOBAL',
    name: 'FATF Global Recommendations',
    currency: 'USD',
    ctrThresholdUsd: 10_000,
    travelRuleUsd: 1_000,
    highValueWireUsd: 50_000,
    p2pSingleThresholdUsd: 5_000,
    p2pWindow7dThresholdUsd: 15_000,
    description:
      'FATF international baseline: $10,000/€10,000 occasional transaction CDD threshold and $1,000/€1,000 Virtual Asset Travel Rule threshold.',
    regulatoryCitation:
      'FATF Recommendation 10 (CDD), Recommendation 15 & Interpretive Note (Virtual Assets Travel Rule), Recommendation 16 (Wire Transfers)',
  },
};
