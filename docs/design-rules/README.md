# Design Rules

The specification for the Loftbox web apps, as it currently stands: visual language, layout, components, microcopy, interaction, tokens, and the design-system inventory. `PRODUCT.md` records behaviour; this directory records how the apps look and respond. Both change with the product.

## Route


| Task                                                               | Read                                                                 | Then                                                                                                         |
| ------------------------------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Page structure, sidebar, split panes                               | [DESIGN.md §5](DESIGN.md#5-layout-principles)                        | [DESIGN.md §1](DESIGN.md#1-visual-theme--atmosphere)                                                         |
| Adding or styling a component                                      | [DESIGN.md §4](DESIGN.md#4-component-standards)                      | [loftbox-design-system.md](loftbox-design-system.md)                                                         |
| Colours, dark mode, contrast                                       | [DESIGN.md §2](DESIGN.md#2-color-roles--layer-system)                | [token-decision-table.md](token-decision-table.md), then [`theme.css`](../../web/shared/src/theme/theme.css) |
| Type sizes, weights, alignment                                     | [DESIGN.md §3](DESIGN.md#3-typography--scale)                        | —                                                                                                            |
| Keyboard, focus, motion, agent-readiness                           | [DESIGN.md §6](DESIGN.md#6-interaction-focus-keyboard--motion)       | [`.agents/skills/ui-sdk/SKILL.md`](../../.agents/skills/ui-sdk/SKILL.md)                                     |
| Labels, empty states, error text                                   | [DESIGN.md §7](DESIGN.md#7-voice--microcopy)                         | [../product-rules/userflows.md](../product-rules/userflows.md)                                               |
| Right pane, file preview, artifacts, connectors, skills, ask-admin | [workspace-pane-and-extensions.md](workspace-pane-and-extensions.md) | [DESIGN.md §5](DESIGN.md#5-layout-principles)                                                                |
| Admin panel, sign-in page, agent sign-in card                      | [admin-and-signin.md](admin-and-signin.md)                           | [DESIGN.md §5](DESIGN.md#5-layout-principles)                                                                |
| Which surface or primitive exists, and past decisions              | [loftbox-design-system.md](loftbox-design-system.md)                 | —                                                                                                            |
| Lint gates, verification                                           | [DESIGN.md §8](DESIGN.md#8-governance--delivery-gate)                | [../infra/lint.md](../infra/lint.md), [../infra/verification.md](../infra/verification.md)                   |
| A product question rather than a design one                        | [../product-rules/README.md](../product-rules/README.md)             | —                                                                                                            |
| The app code and the HTTP surface behind it                        | [../architecture/web.md](../architecture/web.md)                     | —                                                                                                            |


## Documents


| Document                                                             | Purpose                                                                                                                    |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| [DESIGN.md](DESIGN.md)                                               | The specification: theme, colour roles, typography, component standards, layout, interaction, voice, and the delivery gate |
| [token-decision-table.md](token-decision-table.md)                   | Semantic tokens, Light and Dark OKLCH values, pairings, enforcement                                                        |
| [loftbox-design-system.md](loftbox-design-system.md)                 | Surface inventory, shared primitive map, decision log, per-surface build state                                             |
| [admin-and-signin.md](admin-and-signin.md)                           | Portal sign-in and the five admin governance pages                                                                        |
| [workspace-pane-and-extensions.md](workspace-pane-and-extensions.md) | Second round: right pane, computer, files, artifacts, connectors, skills, admin permission                                 |
