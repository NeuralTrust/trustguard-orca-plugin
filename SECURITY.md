# Security Policy

## Supported versions

Only the latest released version of the plugin receives security fixes.

## Reporting a vulnerability

Please do **not** open a public issue for security problems.

Report vulnerabilities privately through
[GitHub Security Advisories](https://github.com/NeuralTrust/trustguard-orca-plugin/security/advisories/new)
for this repository. Include the plugin version, your Orca version and a description of the issue and its impact.

## Handling of secrets

The plugin stores the TrustGuard collector key (`tgk_…`) and the optional TrustGate key (`ag_…`) only in Orca's
encrypted plugin secrets and never writes them to settings, logs or events. Plugin logs contain verdicts, status
codes and timings, never prompt or command content. If you find otherwise, report it as above.
