import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
} from 'lucide-react';
import type { RiskTier } from '../core/types.ts';

interface RiskBadgeProps {
  tier: RiskTier;
  score?: number;
}

const TIER_LABELS: Record<RiskTier, string> = {
  CRITICAL: 'Critical',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
};

export const RiskBadge: React.FC<RiskBadgeProps> = ({ tier, score }) => {
  const renderIcon = () => {
    switch (tier) {
      case 'CRITICAL':
        return <ShieldAlert size={13} aria-hidden="true" />;
      case 'HIGH':
        return <AlertTriangle size={13} aria-hidden="true" />;
      case 'MEDIUM':
        return <AlertCircle size={13} aria-hidden="true" />;
      case 'LOW':
      default:
        return <CheckCircle2 size={13} aria-hidden="true" />;
    }
  };

  return (
    <span className={`badge risk-${tier}`}>
      {renderIcon()}
      <span>
        {TIER_LABELS[tier]}
        {typeof score === 'number' ? ` · ${Math.round(score)}` : ''}
      </span>
    </span>
  );
};
