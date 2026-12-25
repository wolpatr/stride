<div align="center">
  <p>
    <img class="index-logo" src="assets/brand_logo_light_theme.png" width="150" height="150">
  </p>

  <p>
    <img src="https://img.shields.io/badge/license-AGPL%20v3-blue" alt="License">
    <a href="https://github.com/wolpatr/stride/releases">
      <img src="https://img.shields.io/github/v/release/wolpatr/stride?label=release&color=blue" alt="Latest Release">
    </a>
    <a href="https://github.com/wolpatr/stride">
      <img src="https://img.shields.io/github/stars/wolpatr/stride?label=stars&logo=github" alt="Stars">
    </a>
  </p>

  <h2>Stride</h2>
  <p>A self-hosted fitness tracking service</p>
</div>

## What is Stride?

Stride is a self-hosted fitness tracking service designed to give users full control over
their data and hosting environment. It is a rebranded fork of Endurain v0.22.4, built with:

- **Frontend:** Vue.js 3 with TypeScript, Tailwind CSS and shadcn-vue components, with
  Pinia and TanStack Query for state management
- **Backend:** Python FastAPI, Alembic, SQLAlchemy, stravalib and python-garminconnect for
  Strava and Garmin Connect integration, defusedxml for .gpx and .tcx import and fitdecode
  for .fit import
- **Database:** PostgreSQL for efficient data management

To deploy Stride, a Docker image is built from this repository, and a comprehensive example
can be found in the `docker-compose.yml.example` file provided in the project repository.
Configuration is facilitated through environment variables, ensuring flexibility and ease
of customization.

## Features

Stride currently supports:

- Multi-user functionality with admin and user profiles with adaptable interfaces
- Activity import via manual or bulk upload (.gpx, .tcx and .fit files; .fit files are
  preferred)
- Strava integration for syncing activities and gear
- Garmin Connect integration for syncing activities, gear and health data (body composition,
  steps and sleep)
- Activity feeds and statistics (week/month)
- Basic activity privacy settings
- Gear tracking (bicycles, shoes, wetsuits, racquets, skis, snowboards, windsurf gear, water
  sports boards)
- Gear component tracking (e.g., track when components like bike chains need replacing)
- Default gear for activity types
- User pages with stats and activity histories
- Follower features (view activities)
- Multi-language support
- Imperial and metric units support
- Dark/light theme switcher
- Third-party app support (through [API keys](integrate/api-keys.md); the first-party sign-in
  routes are meant for Stride's own apps, see the [first-party sign-in note](integrate/authentication.md))
- Weight, steps, sleep, water intake, bowel movement and fasting logging
- Notification system
- Define and track goals
- MFA TOTP support
- Password reset through email link. Sends emails through the configured SMTP server
- Sign-up with configurable email verification and admin approval
- SSO support (OIDC and OAuth2 identity providers)

## Planned features

Please visit the [ROADMAP.md file on GitHub](https://github.com/wolpatr/stride/blob/main/ROADMAP.md).

## Contributing

Contributions are welcomed! Please open an issue to discuss any changes or improvements
before submitting a PR. Check out the [Contributing Guidelines](https://github.com/wolpatr/stride/blob/main/CONTRIBUTING.md)
for more details.

## License

This project is licensed under the AGPL-3.0 License - see the
[LICENSE](https://github.com/wolpatr/stride/blob/main/LICENSE) file for details.

Stride is a rebranded fork of [Endurain](https://github.com/endurain-project/endurain)
v0.22.4, Copyright Endurain and its contributors. See
[ATTRIBUTION.md](https://github.com/wolpatr/stride/blob/main/ATTRIBUTION.md) for the full
attribution notice.

## Translations

The language switcher in the app lists every available language. Translators who asked to be
credited:

- Catalan by [@rubenixnagios](https://github.com/rubenixnagios)
- Chinese Simplified
- Chinese Traditional
- German by [@ThreeCO](https://github.com/ThreeCO)
- French (FR) [@gwenvador](https://github.com/gwenvador)
- Galician (GL)
- Dutch (NL) [@woutvanderaa](https://github.com/woutvanderaa)
- Portuguese (PT)
- Slovenian (SL) [@thehijacker](https://github.com/thehijacker)
- Spanish (ES) [@rgmelkor](https://github.com/rgmelkor) and [@tinchodin](https://github.com/tinchodin)
- English (US)

Other languages available: Bulgarian, Croatian, Czech, Danish, Estonian, Finnish, Greek,
Hungarian, Italian, Latvian, Lithuanian, Norwegian Bokmål, Polish, Romanian, Serbian, Slovak,
Swedish, Turkish and Ukrainian.
