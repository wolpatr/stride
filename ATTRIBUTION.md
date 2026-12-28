# Attribution

Stride is a rebranded fork of **Endurain**, a self-hosted fitness tracking application.

- Upstream project: Endurain
- Upstream repository: <https://github.com/endurain-project/endurain>
- Upstream version: **v0.22.4** (tag `v0.22.4`, commit `1b2ee3f6ab07f573ddbe60f201a865d27da99e65`)
- Upstream license: GNU Affero General Public License v3.0 (see [`LICENSE`](LICENSE))

Stride credits Endurain and its contributors for the original application. The source in
this repository was imported from the upstream v0.22.4 release and rebranded as Stride;
functional behavior is unchanged apart from product naming, branding and configuration.
Endurain's names, logos and trademark assets are not part of Stride and are not licensed
for use with Stride.

Stride is distributed under the GNU Affero General Public License v3.0. The upstream
`LICENSE` file is preserved verbatim.

## Mobile app

The Stride mobile app in `mobile/` is a rebranded fork of the **Endurain Flutter app**.

- Upstream project: Endurain Flutter app
- Upstream repository: <https://github.com/endurain-project/endurain-flutter>
- Upstream version: **v0.15.1+32** (tag `v0.15.1+32`, commit `db150e08a9aa422f898110c0f221ce2b6fa11715`)
- Upstream license: GNU Affero General Public License v3.0 (verbatim copy in [`mobile/LICENSE`](mobile/LICENSE))

The app in `mobile/` was imported from the upstream v0.15.1+32 release and rebranded as
Stride. Its changes from upstream are product naming, branding and configuration, and the
Stride API and behavior wiring: first-party mobile sign-in with PKCE and token exchange, the
`GET /sync` offline copy, idempotent activity uploads and companion-watch handoffs bound to
the signed-in account. See [`mobile/README.md`](mobile/README.md) for the full list.
Endurain's names, logos and trademark assets are not part of Stride and are not licensed for
use with Stride. Stride credits Endurain and its contributors for the original mobile
application.
