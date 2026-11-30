from sqlalchemy import select

from app import db
from app.models import Staff, Team


def test_staff_email_and_team_lead(client):
    with db.SessionLocal() as session:
        team = session.scalar(select(Team).limit(1))
        team_id = str(team.id)
    payload = {"name": "测试成员", "username": "ticket_staff", "password": "password123", "team_id": team_id,
               "email": " member@example.com "}
    created = client.post("/api/staff", json=payload)
    assert created.status_code == 201, created.text
    assert created.json()["email"] == "member@example.com"
    staff_id = created.json()["id"]
    changed = client.patch(f"/api/teams/{team_id}", json={"lead_id": staff_id})
    assert changed.status_code == 200
    assert changed.json()["lead_name"] == "测试成员"
    assert client.patch(f"/api/staff/{staff_id}", json={"email": "错误邮箱"}).status_code == 422
    cleared = client.patch(f"/api/staff/{staff_id}", json={"email": ""})
    assert cleared.json()["email"] is None
