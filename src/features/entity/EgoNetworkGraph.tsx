import React, { useMemo, useState } from 'react';
import type { EgoGraphData, EgoGraphNode, RiskTier } from '../../core/types.ts';
import { formatUsd, truncateAddress } from '../export/exporters.ts';

interface EgoNetworkGraphProps {
  graph: EgoGraphData;
  hops: 1 | 2;
  onChangeHops: (hops: 1 | 2) => void;
  onPivotEntity: (address: string) => void;
}

interface PositionedNode {
  node: EgoGraphNode;
  x: number;
  y: number;
}

const SVG_W = 840;
const SVG_H = 380;
const CX = SVG_W / 2;
const CY = SVG_H / 2;

function tierColorVar(tier: RiskTier): string {
  switch (tier) {
    case 'CRITICAL':
      return 'var(--risk-critical-bar)';
    case 'HIGH':
      return 'var(--risk-high-bar)';
    case 'MEDIUM':
      return 'var(--risk-medium-bar)';
    case 'LOW':
    default:
      return 'var(--risk-low-bar)';
  }
}

export const EgoNetworkGraph: React.FC<EgoNetworkGraphProps> = ({
  graph,
  hops,
  onChangeHops,
  onPivotEntity,
}) => {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const layout = useMemo(() => {
    const positions = new Map<string, PositionedNode>();
    const hop1 = graph.nodes
      .filter((n) => !n.isFocal && n.hop === 1)
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    const hop2 = graph.nodes
      .filter((n) => !n.isFocal && n.hop >= 2)
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    const focal = graph.nodes.find((n) => n.isFocal);

    if (focal) {
      positions.set(focal.id, { node: focal, x: CX, y: CY });
    }

    const r1 = hop2.length > 0 ? 105 : 138;
    const hop1Angles = new Map<string, number>();

    hop1.forEach((node, idx) => {
      const angle = (2 * Math.PI * idx) / Math.max(hop1.length, 1) - Math.PI / 2;
      hop1Angles.set(node.id, angle);
      positions.set(node.id, {
        node,
        x: CX + Math.cos(angle) * r1 * 1.45,
        y: CY + Math.sin(angle) * r1,
      });
    });

    // Order 2-hop nodes by the average angle of their connected 1-hop neighbors to reduce crossings
    const hop2WithAngle = hop2.map((node) => {
      let sinSum = 0;
      let cosSum = 0;
      let count = 0;
      for (const edge of graph.edges) {
        const neighbor =
          edge.source === node.id
            ? edge.target
            : edge.target === node.id
              ? edge.source
              : null;
        if (neighbor && hop1Angles.has(neighbor)) {
          const ang = hop1Angles.get(neighbor)!;
          sinSum += Math.sin(ang);
          cosSum += Math.cos(ang);
          count += 1;
        }
      }
      const sortAngle = count > 0 ? Math.atan2(sinSum, cosSum) : 0;
      return { node, sortAngle };
    });

    hop2WithAngle.sort(
      (a, b) => a.sortAngle - b.sortAngle || a.node.id.localeCompare(b.node.id)
    );

    const r2 = 158;
    hop2WithAngle.forEach(({ node }, idx) => {
      const angle = (2 * Math.PI * idx) / Math.max(hop2WithAngle.length, 1) - Math.PI / 2;
      positions.set(node.id, {
        node,
        x: CX + Math.cos(angle) * r2 * 2.1,
        y: CY + Math.sin(angle) * r2,
      });
    });

    return positions;
  }, [graph]);

  const activeNode = hoveredNodeId ? layout.get(hoveredNodeId)?.node ?? null : null;

  return (
    <div className="ego-graph-panel">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.6rem',
          marginBottom: '0.7rem',
        }}
      >
        <div>
          <h3 style={{ fontSize: '1.05rem' }}>Interactive Ego-Network Flow</h3>
          <p style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            {graph.nodes.length} nodes · {graph.edges.length} directed edges · Click any
            counterparty node to pivot this case inspector
          </p>
        </div>
        <div className="segmented-group" role="group" aria-label="Graph hop depth">
          <button
            type="button"
            className={`segmented-btn${hops === 1 ? ' active' : ''}`}
            aria-pressed={hops === 1}
            onClick={() => onChangeHops(1)}
          >
            1-Hop
          </button>
          <button
            type="button"
            className={`segmented-btn${hops === 2 ? ' active' : ''}`}
            aria-pressed={hops === 2}
            onClick={() => onChangeHops(2)}
          >
            2-Hop
          </button>
        </div>
      </div>

      {graph.nodes.length <= 1 ? (
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.84rem', padding: '1rem 0' }}>
          No counterparty edges found for this entity.
        </p>
      ) : (
        <svg
          className="ego-graph-svg"
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          role="img"
          aria-label={`Ego network graph around ${graph.focalAddress} showing ${graph.nodes.length - 1} connected entities across ${hops} hop${hops === 1 ? '' : 's'}`}
        >
          <defs>
            {(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const).map((tier) => (
              <marker
                key={tier}
                id={`fs-arrow-${tier}`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill={tierColorVar(tier)} />
              </marker>
            ))}
          </defs>

          {/* Directed Edges */}
          {graph.edges.map((edge) => {
            const src = layout.get(edge.source);
            const dst = layout.get(edge.target);
            if (!src || !dst) return null;

            const dx = dst.x - src.x;
            const dy = dst.y - src.y;
            const dist = Math.hypot(dx, dy) || 1;
            const srcR = src.node.isFocal ? 22 : src.node.hop === 1 ? 14 : 10;
            const dstR = dst.node.isFocal ? 24 : dst.node.hop === 1 ? 16 : 12;
            const x1 = src.x + (dx / dist) * srcR;
            const y1 = src.y + (dy / dist) * srcR;
            const x2 = dst.x - (dx / dist) * dstR;
            const y2 = dst.y - (dy / dist) * dstR;

            const strokeW = Math.max(
              1.2,
              Math.min(5.5, Math.log10(Math.max(edge.totalUsd, 1) + 1) * 0.95)
            );
            const isHighlighted =
              hoveredNodeId === edge.source || hoveredNodeId === edge.target;

            return (
              <line
                key={edge.id}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={tierColorVar(edge.riskLevel)}
                strokeWidth={isHighlighted ? strokeW + 1 : strokeW}
                strokeOpacity={hoveredNodeId && !isHighlighted ? 0.22 : 0.72}
                markerEnd={`url(#fs-arrow-${edge.riskLevel})`}
              >
                <title>{`${truncateAddress(edge.source)} → ${truncateAddress(edge.target)}: ${formatUsd(edge.totalUsd)} (${edge.txCount} tx${edge.txCount === 1 ? '' : 's'}, max score ${Math.round(edge.maxScore)})`}</title>
              </line>
            );
          })}

          {/* Nodes */}
          {Array.from(layout.values()).map(({ node, x, y }) => {
            const radius = node.isFocal ? 20 : node.hop === 1 ? 13 : 9;
            const fill = tierColorVar(node.riskLevel);
            const isActive = hoveredNodeId === node.id;

            return (
              <g
                key={node.id}
                transform={`translate(${x}, ${y})`}
                role={node.isFocal ? undefined : 'button'}
                tabIndex={node.isFocal ? undefined : 0}
                aria-label={
                  node.isFocal
                    ? `Focal entity ${node.id}, score ${Math.round(node.score)}`
                    : `Pivot to counterparty ${node.id}, ${node.riskLevel} risk score ${Math.round(node.score)}, volume ${formatUsd(node.totalVolumeUsd)}`
                }
                style={{ cursor: node.isFocal ? 'default' : 'pointer' }}
                onMouseEnter={() => setHoveredNodeId(node.id)}
                onMouseLeave={() => setHoveredNodeId(null)}
                onFocus={() => setHoveredNodeId(node.id)}
                onBlur={() => setHoveredNodeId(null)}
                onClick={() => {
                  if (!node.isFocal) onPivotEntity(node.id);
                }}
                onKeyDown={(event) => {
                  if (!node.isFocal && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    onPivotEntity(node.id);
                  }
                }}
              >
                {node.isFocal && (
                  <circle
                    r={radius + 6}
                    fill="none"
                    stroke="var(--accent-gold)"
                    strokeWidth="2.5"
                  />
                )}
                {node.isSanctioned && (
                  <circle
                    r={radius + 3}
                    fill="none"
                    stroke="var(--risk-critical-text)"
                    strokeWidth="2"
                    strokeDasharray="3 2"
                  />
                )}
                <circle
                  r={radius}
                  fill={fill}
                  stroke={isActive ? 'var(--accent-gold)' : 'var(--surface-color)'}
                  strokeWidth={isActive ? 2.8 : 1.8}
                />
                <text
                  y={radius + 13}
                  textAnchor="middle"
                  fontSize={node.isFocal ? '10' : '9'}
                  fontWeight={node.isFocal ? '700' : '500'}
                  fill="var(--text-primary)"
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  {node.isFocal ? 'FOCAL' : truncateAddress(node.label, 5, 4)}
                </text>
                {node.isFocal && (
                  <text
                    y={4}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill="#ffffff"
                  >
                    {Math.round(node.score)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.5rem',
          marginTop: '0.6rem',
          fontSize: '0.76rem',
          color: 'var(--text-secondary)',
          minHeight: 22,
        }}
      >
        {activeNode ? (
          <span className="mono" style={{ color: 'var(--text-primary)' }}>
            {activeNode.id} · {activeNode.riskLevel} ({Math.round(activeNode.score)}) ·{' '}
            {formatUsd(activeNode.totalVolumeUsd)} · Hop {activeNode.hop}
            {activeNode.isSanctioned ? ' · SANCTIONED MATCH' : ''}
          </span>
        ) : (
          <span>
            Edge width scales with log(USD). Dashed ring indicates sanctions match. Hover or focus
            any node for details.
          </span>
        )}
      </div>
    </div>
  );
};
