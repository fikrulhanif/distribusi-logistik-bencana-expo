import pytest
from sqlalchemy import select

from app.core.security import verify_password
from app.models.master import User

API = "/api/v1"


def _login(client, email: str, password: str = "secret") -> dict[str, str]:
    response = client.post(
        f"{API}/auth/login",
        json={"email": email, "password": password},
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


@pytest.mark.parametrize("email", ["admin@test.id", "relawan@test.id"])
def test_change_password_success_all_roles(client, db, base_data, email):
    headers = _login(client, email)

    response = client.patch(
        f"{API}/auth/change-password",
        headers=headers,
        json={"password_lama": "secret", "password_baru": "baru123"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["message"]

    old_login = client.post(
        f"{API}/auth/login",
        json={"email": email, "password": "secret"},
    )
    assert old_login.status_code == 401

    new_login = client.post(
        f"{API}/auth/login",
        json={"email": email, "password": "baru123"},
    )
    assert new_login.status_code == 200, new_login.text

    db.expire_all()
    user = db.scalar(select(User).where(User.email == email))
    assert user is not None
    assert verify_password("baru123", user.password_hash)


def test_change_password_wrong_old_password_returns_400(client, base_data):
    headers = _login(client, "admin@test.id")

    response = client.patch(
        f"{API}/auth/change-password",
        headers=headers,
        json={"password_lama": "salah", "password_baru": "baru123"},
    )
    assert response.status_code == 400, response.text
    assert "salah" in response.json()["detail"].lower()

    still_old = client.post(
        f"{API}/auth/login",
        json={"email": "admin@test.id", "password": "secret"},
    )
    assert still_old.status_code == 200, still_old.text


def test_change_password_too_short_returns_422(client, base_data):
    headers = _login(client, "admin@test.id")

    response = client.patch(
        f"{API}/auth/change-password",
        headers=headers,
        json={"password_lama": "secret", "password_baru": "12345"},
    )
    assert response.status_code == 422, response.text


def test_change_password_same_as_old_returns_422(client, base_data):
    headers = _login(client, "admin@test.id")

    response = client.patch(
        f"{API}/auth/change-password",
        headers=headers,
        json={"password_lama": "secret", "password_baru": "secret"},
    )
    assert response.status_code == 422, response.text


def test_change_password_requires_auth(client, base_data):
    response = client.patch(
        f"{API}/auth/change-password",
        json={"password_lama": "secret", "password_baru": "baru123"},
    )
    assert response.status_code == 401
