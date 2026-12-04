```mermaid
flowchart TD
  U((You: ask · decide)) -->|a request| OP{operator: the path}
  OP -->|which path?| D[Direct: small fix] & OR[Orchestrated: lanes] & DB[Debug: 2+ symptoms]
  OR -->|contract first| CON[round contract] & AR[architect: design]
  DB -->|one per zone| CD[code-debugger ×N]
  D --> TF[failing test first]
  CON & AR --> CW[code-writer lanes]
  CD -->|fix spec| CW
  TF --> FX[fix in main session]
  CW -->|branches| LE[lead-engineer: merge]
  FX -->|CCN · SARIF · arch| CH[code-health review]
  LE -->|the diff| IG[invariant-guard] & RV[reviewer: proofs]
  CH --> RV
  IG & RV -->|one reason each| CB[commit-blocks]
  CB -->|git commit| GT[commit gate (hook)]
  GT -->|tested + reviewed| KS[kit: gate · ship]
  KS -->|the only writer| R[repo state: .shark/]
  KS -->|JSON| P>shark-overdrive pane]
  classDef you fill:#f1f5f9,stroke:#94a3b8,color:#0f172a
  classDef op fill:#1d4ed8,stroke:#60a5fa,color:#ffffff
  classDef path fill:#ede9fe,stroke:#8b5cf6,color:#2e1065
  classDef agent fill:#dcfce7,stroke:#22c55e,color:#052e16
  classDef check fill:#fee2e2,stroke:#ef4444,color:#450a0a
  classDef commit fill:#fef3c7,stroke:#f59e0b,color:#451a03
  classDef state fill:#ccfbf1,stroke:#14b8a6,color:#042f2e
  classDef view fill:#fae8ff,stroke:#d946ef,color:#4a044e
  class U you
  class OP op
  class D,OR,DB path
  class CON,AR,CD,TF,CW,FX,LE agent
  class CH,IG,RV,GT check
  class CB commit
  class KS,R state
  class P view
```
