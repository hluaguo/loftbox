# Product Rules

Why Loftbox exists and what it is for, in the terms the product is judged by. `PRODUCT.md` says what the software does; these documents decide what belongs in the product at all.

| Document | Purpose |
|---|---|
| [STRATEGY.md](STRATEGY.md) | The intended customer, product positioning, commercial open-source model, and development priorities |
| [PRINCIPLES.md](PRINCIPLES.md) | The four principles, and the seven-question feature gate every new capability has to pass |
| [userflows.md](userflows.md) | The nine end-to-end flows, from sign-in to admin governance and routines |

## Where these fit

- A product or investment decision: use [STRATEGY.md](STRATEGY.md) to identify the customer, the outcome and the evidence needed to expand.
- A new capability, screen or interaction: answer the feature gate in [PRINCIPLES.md §1](PRINCIPLES.md#1-serve-real-work-pursue-excellence) before writing code.
- A UI change: the flows here say what the user must be able to do; [../design-rules/README.md](../design-rules/README.md) says how it looks and responds.
- A behaviour or API change: `PRODUCT.md`, whose Status section records what is not built.

`userflows.md` opens with the one place a flow runs ahead of the spec (zero-interstitial wake), so read that note before implementing Flow 1.
