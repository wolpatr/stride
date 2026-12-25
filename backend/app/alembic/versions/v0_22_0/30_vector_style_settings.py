"""Add the external vector style settings for the interactive map

``server_settings.vector_style_url`` stores the external MapLibre vector style URL (OpenFreeMap Liberty
by default) and ``vector_style_attribution`` the attribution required by that provider. Both columns are
added with server defaults so existing installs get the default OpenFreeMap style, with no tile server
or tile proxying on the application server.

The downgrade drops both columns.

Revision ID: b4e9f2a7c1d8
Revises: a7d3e91c5b20
Create Date: 2026-12-25 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b4e9f2a7c1d8"
down_revision: str | None = "a7d3e91c5b20"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_DEFAULT_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty"
_DEFAULT_STYLE_ATTRIBUTION = (
    '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors '
    '&copy; <a href="https://openmaptiles.org/" target="_blank">OpenMapTiles</a> '
    '&copy; <a href="https://openfreemap.org/" target="_blank">OpenFreeMap</a>'
)


def upgrade() -> None:
    """Add ``vector_style_url`` and ``vector_style_attribution`` with the OpenFreeMap defaults."""
    op.add_column(
        "server_settings",
        sa.Column(
            "vector_style_url",
            sa.String(length=2048),
            server_default=_DEFAULT_STYLE_URL,
            nullable=False,
            comment="External vector style URL for the interactive map",
        ),
    )
    op.add_column(
        "server_settings",
        sa.Column(
            "vector_style_attribution",
            sa.String(length=1024),
            server_default=_DEFAULT_STYLE_ATTRIBUTION,
            nullable=False,
            comment="Attribution string for the vector style",
        ),
    )


def downgrade() -> None:
    """Drop the vector style settings."""
    op.drop_column("server_settings", "vector_style_attribution")
    op.drop_column("server_settings", "vector_style_url")
