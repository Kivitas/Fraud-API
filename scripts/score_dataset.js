import fs from 'fs';
import Papa from 'papaparse';
import { analyzeTransaction } from '../src/lib/analyzer.js';

const inputFile = './data/sample_ledger_100k.csv';
const outputFile = './data/scored_ledger_100k.csv';

console.log('Loading dataset...');
const csvData = fs.readFileSync(inputFile, 'utf8');

Papa.parse(csvData, {
  header: true,
  skipEmptyLines: true,
  complete: (results) => {
    console.log(`Parsed ${results.data.length} records. Running inference...`);
    
    // Run the model on every row
    const scoredData = results.data.map(row => {
      const analysis = analyzeTransaction(row);
      // Combine original row with model output
      return {
        ...row,
        model_score: analysis.score,
        model_risk_level: analysis.risk_level,
        model_is_tp_fp: analysis.is_malicious_ground_truth
      };
    });

    console.log('Inference complete. Writing to CSV...');
    
    const outputCsv = Papa.unparse(scoredData);
    fs.writeFileSync(outputFile, outputCsv, 'utf8');
    
    console.log(`Done! Scored dataset saved to ${outputFile}`);
  }
});
