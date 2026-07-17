# Fraud Sentinel

**Private Wealth Ledger Analysis & Compliance Engine**

Fraud Sentinel is a cutting-edge, 100% client-side application designed to audit massive financial ledgers for suspicious activity, anomalous capital flows, and compliance violations. Built with modern web technologies, it ensures zero-knowledge privacy by processing all highly sensitive financial data entirely within the browser.

## Key Features

- **Zero-Knowledge Privacy:** No backend servers. Financial ledgers never leave the user's browser.
- **Cross-Platform Support:** Seamlessly parses both `.csv` and `.xlsx` ledgers containing hundreds of thousands of transactions.
- **Advanced Heuristics:** Detects both Crypto-native fraud (Mixers, Sanctioned Wallets, Bridge exploits) and Traditional Fiat anomalies (Massive opaque wires, high-velocity payment app usage).
- **Live Calibration Metrics:** Computes real-time Precision, Recall, and Accuracy scores against ground-truth labels for uploaded datasets.
- **Enterprise UI/UX:** A highly responsive, glassmorphism-inspired "old money" aesthetic designed for private wealth management.

## Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) (v18 or higher recommended)

### Installation
1. Clone the repository:
   ```bash
   git clone https://github.com/kivitas/fraud-sentinel.git
   cd fraud-sentinel
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start the development server:
   ```bash
   npm run dev
   ```

### Building for Production
To build the static assets for deployment:
```bash
npm run build
```
This will generate a `dist/` directory that can be hosted on any static hosting provider.

## Deployment

Fraud Sentinel is fully optimized for edge networks like **Cloudflare Pages** and **GitHub Pages**. 
Because it is a static Single Page Application (SPA), it requires no server-side compute.

To deploy on Cloudflare Pages:
1. Connect your GitHub repository to Cloudflare Pages.
2. Set the build framework to **Vite**.
3. Set the build command to `npm run build`.
4. Set the output directory to `dist`.

## License
MIT License
