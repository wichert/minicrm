# Changelog

## [1.8.0](https://github.com/wichert/minicrm/compare/v1.7.0...v1.8.0) (2026-12-25)


### Features

* **inbox:** show the list and the open thread in one view ([#86](https://github.com/wichert/minicrm/issues/86)) ([716a5d8](https://github.com/wichert/minicrm/commit/716a5d810d5015bdb6bc26b6caec9fca442d82e9))


### Bug Fixes

* **dev-oidc:** only redirect to registered callback URLs ([#84](https://github.com/wichert/minicrm/issues/84)) ([bf833c8](https://github.com/wichert/minicrm/commit/bf833c80d895dcaa57687e7cd73b1f453bd6fafc))

## [1.7.0](https://github.com/wichert/minicrm/compare/v1.6.0...v1.7.0) (2026-12-24)


### Features

* **reply:** save attachments in drafts ([#80](https://github.com/wichert/minicrm/issues/80)) ([31fd0d0](https://github.com/wichert/minicrm/commit/31fd0d0e887a450a69e968c7d6983e66d2c114a3))

## [1.6.0](https://github.com/wichert/minicrm/compare/v1.5.2...v1.6.0) (2026-12-23)


### Features

* **reply:** select the recipients of a reply ([#78](https://github.com/wichert/minicrm/issues/78)) ([fcd19cf](https://github.com/wichert/minicrm/commit/fcd19cf5f9eb7964ab1f5359ef89b7d7eb2556db))
* **reply:** show undelivered replies on the thread page ([#79](https://github.com/wichert/minicrm/issues/79)) ([8f0a337](https://github.com/wichert/minicrm/commit/8f0a3373be6b9750f2d312f58e351c11647280e8))
* **reply:** support multiple attachments ([#76](https://github.com/wichert/minicrm/issues/76)) ([6207aef](https://github.com/wichert/minicrm/commit/6207aefa4b0ed4a94baeb157a47a5edda0b69936))

## [1.5.2](https://github.com/wichert/minicrm/compare/v1.5.1...v1.5.2) (2026-11-12)


### Bug Fixes

* **inbox:** allow focused filters to submit ([#66](https://github.com/wichert/minicrm/issues/66)) ([aeffd0f](https://github.com/wichert/minicrm/commit/aeffd0fc325be2e456ee7ec43fc00349a44ebba7))

## [1.5.1](https://github.com/wichert/minicrm/compare/v1.5.0...v1.5.1) (2026-11-12)


### Bug Fixes

* **auth:** log claims on oidc callback ([#64](https://github.com/wichert/minicrm/issues/64)) ([a35eb23](https://github.com/wichert/minicrm/commit/a35eb234ee1fa1df235c03495cd4ac2cf73335cc))

## [1.5.0](https://github.com/wichert/minicrm/compare/v1.4.0...v1.5.0) (2026-11-12)


### Features

* **auth:** fall back to UserInfo for missing ID-token claims ([#58](https://github.com/wichert/minicrm/issues/58)) ([868d099](https://github.com/wichert/minicrm/commit/868d099930c5b3839370580bde5132d75fa6ea30))
* **auth:** support public OIDC clients with PKCE-only authentication ([#57](https://github.com/wichert/minicrm/issues/57)) ([1b3df93](https://github.com/wichert/minicrm/commit/1b3df933936b36807b3c5cd17df4b585c4847e55))

## [1.4.0](https://github.com/wichert/minicrm/compare/v1.3.0...v1.4.0) (2026-11-03)


### Features

* **ui:** drop the timestamp from open thread rows ([#54](https://github.com/wichert/minicrm/issues/54)) ([28c6e38](https://github.com/wichert/minicrm/commit/28c6e384204566e6f35585841e5e227215a72815))


### Bug Fixes

* **ui:** anchor pull-to-refresh indicator to the navbar's paint space ([#49](https://github.com/wichert/minicrm/issues/49)) ([e515a32](https://github.com/wichert/minicrm/commit/e515a32e45822aa3ac7b501b3adc6f47f432f15c)), closes [#42](https://github.com/wichert/minicrm/issues/42)
* **ui:** never let hover states move layout ([#52](https://github.com/wichert/minicrm/issues/52)) ([ccb9382](https://github.com/wichert/minicrm/commit/ccb93828141b845a5f72b89c7f5e361ad1bb96ee))

## [1.3.0](https://github.com/wichert/minicrm/compare/v1.2.1...v1.3.0) (2026-11-02)


### Features

* **inbox:** persist filter state across split view ([#44](https://github.com/wichert/minicrm/issues/44)) ([77669f3](https://github.com/wichert/minicrm/commit/77669f31cb353a068392fc0b563279cd6d23ee25)), closes [#43](https://github.com/wichert/minicrm/issues/43)
* **web:** calculate customer waiting time ([#47](https://github.com/wichert/minicrm/issues/47)) ([6ebcce5](https://github.com/wichert/minicrm/commit/6ebcce57696a7f4638d71a50fcab6289a041fb51)), closes [#40](https://github.com/wichert/minicrm/issues/40)


### Bug Fixes

* **split:** correct pane refresh and tab targeting ([#45](https://github.com/wichert/minicrm/issues/45)) ([de9bc6e](https://github.com/wichert/minicrm/commit/de9bc6ea8b69038a594a7eba803eace5a1af6644)), closes [#41](https://github.com/wichert/minicrm/issues/41)
* **ui:** pull-to-refresh content-only and navbar name ([#46](https://github.com/wichert/minicrm/issues/46)) ([2228f53](https://github.com/wichert/minicrm/commit/2228f53874307948ca5fc87bbf7d3dfee7d5b0cf)), closes [#42](https://github.com/wichert/minicrm/issues/42)

## [1.2.1](https://github.com/wichert/minicrm/compare/v1.2.0...v1.2.1) (2026-10-29)


### Bug Fixes

* **web:** keep split view and filters consistent across list and detail navigation ([#33](https://github.com/wichert/minicrm/issues/33)) ([1a22876](https://github.com/wichert/minicrm/commit/1a22876c940b7fa7dd5c72cb9017e32bacf8363d))

## [1.2.0](https://github.com/wichert/minicrm/compare/v1.1.0...v1.2.0) (2026-10-29)


### Features

* **inbox:** streamline queue actions, customer history, and mobile cards ([#17](https://github.com/wichert/minicrm/issues/17)) ([9cfa662](https://github.com/wichert/minicrm/commit/9cfa662e3c8cea4005a4ebd29025a5f313ef90f6))
* **ops:** add /healthz probe and wait for schema in seed CLI ([#20](https://github.com/wichert/minicrm/issues/20)) ([57f12be](https://github.com/wichert/minicrm/commit/57f12beffc34544a5c7fae3541027957441662d4))
* **seed:** load demo content from YAML through the real pipeline ([#16](https://github.com/wichert/minicrm/issues/16)) ([ff6971d](https://github.com/wichert/minicrm/commit/ff6971d19c666d94a48a8112c9d3e704a2a0c33e))
* **web:** compact inbox chrome, filters and rows (W2) ([#25](https://github.com/wichert/minicrm/issues/25)) ([1914e80](https://github.com/wichert/minicrm/commit/1914e804490ef42065d68e4601d4ed36ea59e3d9))
* **web:** compact mobile thread detail with reachable reply (W5) ([#28](https://github.com/wichert/minicrm/issues/28)) ([55fd60b](https://github.com/wichert/minicrm/commit/55fd60bbdfe6a1ed3bcdbf40cb0805485c788dbf))
* **web:** contextual bulk actions bar and mobile selection mode (W3) ([#27](https://github.com/wichert/minicrm/issues/27)) ([5307ef5](https://github.com/wichert/minicrm/commit/5307ef5ea6a820a49fceabfdaa91d4cbc419a8a7))
* **web:** inbox parity, sorting, pagination and keyboard navigation (W7) ([#31](https://github.com/wichert/minicrm/issues/31)) ([fa931f9](https://github.com/wichert/minicrm/commit/fa931f9765cfefbc00713561a7d511d296c978fb))
* **web:** mobile card layout and sectioned settings page (W6) ([#30](https://github.com/wichert/minicrm/issues/30)) ([e1841ae](https://github.com/wichert/minicrm/commit/e1841aeb5750d66985ed49779bfcc865bbcc2cd3))
* **web:** readable split pane, quiet list, Longest waiting sort, richer history panel ([#32](https://github.com/wichert/minicrm/issues/32)) ([d012841](https://github.com/wichert/minicrm/commit/d01284106bb6c8a4e2f1f50653e6750cff49b085))
* **web:** split master-detail layout on wide viewports (W4) ([#29](https://github.com/wichert/minicrm/issues/29)) ([71ba142](https://github.com/wichert/minicrm/commit/71ba14245633cc59af98a656f4522cdd6cea93b3))
* **web:** thread-age badges and Needs attention inbox view (W1) ([#24](https://github.com/wichert/minicrm/issues/24)) ([33110ec](https://github.com/wichert/minicrm/commit/33110ec8486590f2b27f3cd4b4b13069d48abf65))


### Bug Fixes

* **compose:** make mailpit wait for the dev TLS certificate ([#21](https://github.com/wichert/minicrm/issues/21)) ([153f1e4](https://github.com/wichert/minicrm/commit/153f1e4ce7dfa86fc91ce516c57c1f0c5e2ecd25))
* **seed:** supply unused required config variables in the seed CLI ([#19](https://github.com/wichert/minicrm/issues/19)) ([48381ef](https://github.com/wichert/minicrm/commit/48381effae4e3679841e20e332b792c58ec1a0d0))
* **web:** render form control text at a normal font weight ([#22](https://github.com/wichert/minicrm/issues/22)) ([669e2e1](https://github.com/wichert/minicrm/commit/669e2e1d502a770d2b5f329f73cce39dec9a0037))

## [1.1.0](https://github.com/wichert/minicrm/compare/v1.0.0...v1.1.0) (2026-10-28)


### Features

* **compose:** support formatted replies and drafts ([#10](https://github.com/wichert/minicrm/issues/10)) ([0a2ee76](https://github.com/wichert/minicrm/commit/0a2ee76af22a570b95ef11e6bdd232d2cae17d64))
* **drafts:** persist shared reply drafts ([#9](https://github.com/wichert/minicrm/issues/9)) ([0823ca5](https://github.com/wichert/minicrm/commit/0823ca592ebe79d498e0257bc7d0b95ef448db85))
* **inbox:** add bulk spam triage and recovery ([#11](https://github.com/wichert/minicrm/issues/11)) ([a06ab15](https://github.com/wichert/minicrm/commit/a06ab151258ed2b9881b4b8ed7d1e0c06493b54c))
* **inbox:** assign conversations from the queue ([#12](https://github.com/wichert/minicrm/issues/12)) ([9cfeecb](https://github.com/wichert/minicrm/commit/9cfeecbe297e6826b7b7d1a8b4323ec53bdee1a9))
* **inbox:** indicate mobile status-tab overflow ([#4](https://github.com/wichert/minicrm/issues/4)) ([ad72cb7](https://github.com/wichert/minicrm/commit/ad72cb73657e5f275b8d108846e959e76b9f2dc7))
* **inbox:** paginate and search conversations ([#5](https://github.com/wichert/minicrm/issues/5)) ([2d4aa05](https://github.com/wichert/minicrm/commit/2d4aa059d5bb1acfe1f20002fcf9f56f962367a8))
* **inbox:** show customer conversation history ([#6](https://github.com/wichert/minicrm/issues/6)) ([319d206](https://github.com/wichert/minicrm/commit/319d206c9f6a91ba08bd45ec0fc85aa5bbbcdee5))
* **mail:** allow per-message remote image loading ([#8](https://github.com/wichert/minicrm/issues/8)) ([27d6227](https://github.com/wichert/minicrm/commit/27d62271b2601e71df27b215523a28cae2cfaa7c))
* **workflow:** complete new conversations atomically ([#7](https://github.com/wichert/minicrm/issues/7)) ([8b772fc](https://github.com/wichert/minicrm/commit/8b772fc319ed39c739762b6b85a48a1445b1636b))

## 1.0.0 (2026-10-22)


### Features

* **ci:** automate releases with test-gated image publishing ([f78a554](https://github.com/wichert/minicrm/commit/f78a5543c644d3b3158dfc60d1b30a6acd577106))
* **web:** add progressive web app support and refresh-aligned sessions ([#1](https://github.com/wichert/minicrm/issues/1)) ([0f0e709](https://github.com/wichert/minicrm/commit/0f0e7092b1d1d932274d15c4b912a7a077525c50))


### Bug Fixes

* **release:** give release-please an access token ([#2](https://github.com/wichert/minicrm/issues/2)) ([2144283](https://github.com/wichert/minicrm/commit/2144283035e05d7b5553ef85acac5b4f426e5995))
