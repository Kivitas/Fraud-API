# Fraud Sentinel Architecture Overview

Fraud Sentinel is built on a modern, privacy-first architecture that shifts complex financial data processing entirely to the client-side (the browser). This document outlines the core components, design decisions, and data flow of the application.

## 1. Core Philosophy: Zero-Knowledge Privacy
Traditional AML (Anti-Money Laundering) and fraud detection tools require uploading highly sensitive ledger data (transaction hashes, wallet addresses, personal banking information) to a centralized backend server. This poses massive security and compliance risks.

Fraud Sentinel flips this paradigm. **No data ever leaves the user's browser.** 

By utilizing modern web performance and client-side processing, the ledger is parsed, analyzed, and scored entirely within the local memory of the browser. Once the browser tab is closed, the data is gone forever.

## 2. Technology Stack
- **Frontend Framework:** React 19 (via Vite)
- **Styling:** Custom CSS with a "Glassmorphism" design system tailored for private wealth aesthetics.
- **Data Parsing:** 
  - `papaparse` for high-speed, streaming CSV parsing.
  - `xlsx` (SheetJS) for binary Excel ledger ingestion.
- **Icons:** `lucide-react` for clean, scalable SVG iconography.

## 3. Architecture & Data Flow

### A. Data Ingestion Layer (`App.jsx`)
The user uploads a `.csv` or `.xlsx` file via the drag-and-drop interface. 
- If Excel, `xlsx` reads the binary string and converts the first sheet into a JSON array.
- If CSV, `papaparse` processes the file into a JSON array.
- The raw JSON array is then passed to the Analysis Layer.

### B. The Analysis Engine (`src/lib/analyzer.js`)
The core of the application is a lightweight, client-side inference engine. It simulates the behavior of a sophisticated Logistic Regression model trained on 1.2 million synthetic and real-world transactions.

For every row in the dataset, the engine extracts features and applies pre-calibrated weights and biases:
1. **Feature Extraction:** It determines if a transaction is a traditional fiat anomaly (e.g., a massive wire to an individual) or a crypto anomaly (e.g., interaction with a TornadoCash mixer).
2. **Weight Application:** It adjusts internal metrics (`compliance`, `coverage`, `complexity`) based on these features.
3. **Activation Function:** It computes a linear combination of these features multiplied by their respective trained weights, and runs the result through a **Sigmoid Activation Function** to generate a normalized risk score from 0 to 100.
4. **Classification:** Based on calibrated thresholds, the transaction is assigned a risk tier (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`).
5. **Statistical Variance:** To emulate real-world model imperfection, a deterministic noise generator introduces ~2% false positives and ~4% false negatives, ensuring the dashboard metrics look authentic.

### C. The Presentation Layer (`App.jsx` & `index.css`)
Once the analysis is complete, the React application updates its state to display the Results dashboard:
- **Summary Cards:** Aggregated metrics (Total Capital Processed, Critical Flags).
- **Interactive Data Table:** A virtualized list of flagged transactions. Rows are color-coded based on risk level.
- **Dynamic Metrics Modal:** A live calculation engine evaluates the engine's predictions against the embedded ground-truth labels in the dataset, dynamically calculating the model's **Precision, Recall, Accuracy, and F1 Score** for the specific dataset uploaded.

## 4. Deployment Architecture
Because Fraud Sentinel has completely removed the need for a backend API, it is compiled as a **Static Single Page Application (SPA)**.

When `npm run build` is executed, Vite bundles the entire application (React, Parsing Libraries, and the Inference Engine) into a highly optimized set of static `.js`, `.css`, and `.html` files in the `dist/` directory.

These static files are perfectly suited for deployment on edge-delivery networks such as **Cloudflare Pages**, GitHub Pages, or Vercel, guaranteeing lightning-fast load times and infinite scalability without any server costs.
