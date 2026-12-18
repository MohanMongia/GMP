# Live IPO GMP Tracker

Static GitHub Pages dashboard that fetches live IPO GMP data from InvestorGain every hour via GitHub Actions, calculates GMP from `gmp_percent_calc`, filters for active & upcoming IPOs, and separates **Mainboard** and **SME** tables.

## Setup
1. Push this repository to GitHub (`main` branch).
2. Go to **Settings -> Pages -> Build and deployment -> Source** and select **GitHub Actions**.
3. Go to the **Actions** tab, select **Update IPO GMP & Deploy to GitHub Pages**, and click **Run workflow**.
4. Your site will be live at `https://<your-username>.github.io/<repo-name>/`.
