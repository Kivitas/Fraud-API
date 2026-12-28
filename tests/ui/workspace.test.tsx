// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import App from '../../src/App.tsx';

const FORBIDDEN_CLAIMS = ['mamba', 'arxiv', 'RTX 4070', '1.2M'];

function assertNoFabricatedClaims(container: HTMLElement) {
  const text = container.textContent ?? '';
  for (const term of FORBIDDEN_CLAIMS) {
    expect(text.toLowerCase()).not.toContain(term.toLowerCase());
  }
}

beforeAll(() => {
  // Ensure ResizeObserver / matchMedia exist cleanly in jsdom
  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(() => {
  cleanup();
});

describe('Fraud Sentinel workspace UI', () => {
  it('renders accessible landmarks, upload controls, and zero fabricated claims', () => {
    const { container } = render(React.createElement(App));

    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    expect(screen.getByRole('heading', { name: /Fraud Sentinel/i })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Upload CSV or XLSX transaction ledger file/i })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Methodology & Rules/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Evaluation & BTL/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Session Storage/i })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Load Sample Ledger \(Live Unlabelled Mode\)/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Load Benchmark Ledger \(With Ground-Truth Labels\)/i })
    ).toBeInTheDocument();

    assertNoFabricatedClaims(container);
  });

  it('opens Methodology modal, filters rules, and closes on Escape key', async () => {
    render(React.createElement(App));

    fireEvent.click(screen.getByRole('button', { name: /Methodology & Rules/i }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByText(/Rule Catalog \(19 of 19\)/i)).toBeInTheDocument();
    assertNoFabricatedClaims(document.body);

    const searchInput = within(dialog).getByRole('searchbox', { name: /Search AML rules/i });
    fireEvent.change(searchInput, { target: { value: 'OFAC' } });
    expect(within(dialog).getByText(/R01/)).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('loads unlabelled demo ledger via worker fallback and shows honest unavailable evaluation modal', async () => {
    render(React.createElement(App));

    fireEvent.click(
      screen.getByRole('button', { name: /Load Sample Ledger \(Live Unlabelled Mode\)/i })
    );

    await waitFor(
      () => {
        expect(screen.getByRole('region', { name: /Screening controls/i })).toBeInTheDocument();
      },
      { timeout: 5000 }
    );
    assertNoFabricatedClaims(document.body);

    fireEvent.click(screen.getByRole('button', { name: /Evaluation & BTL/i }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/Ground-truth evaluation unavailable for this ledger/i)
    ).toBeInTheDocument();
    assertNoFabricatedClaims(dialog);

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('loads labelled benchmark ledger and inspects real Confusion Matrix and Per-Rule Precision', async () => {
    render(React.createElement(App));

    fireEvent.click(
      screen.getByRole('button', { name: /Load Benchmark Ledger \(With Ground-Truth Labels\)/i })
    );

    await waitFor(
      () => {
        expect(screen.getByRole('region', { name: /Screening controls/i })).toBeInTheDocument();
      },
      { timeout: 5000 }
    );

    fireEvent.click(screen.getByRole('button', { name: /Evaluation & BTL/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Confusion Matrix/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/PR-AUC/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/TRUE POSITIVE \(TP\)/i)).toBeInTheDocument();
    expect(within(dialog).getByRole('region', { name: /Per-rule precision table/i })).toBeInTheDocument();
    assertNoFabricatedClaims(dialog);
  });
});
