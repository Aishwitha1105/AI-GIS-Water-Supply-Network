
import json
import secrets
import getpass
import uuid
import sys
import warnings

from urllib.request import Request, build_opener, ProxyHandler
from urllib.error import HTTPError


BASE_URL = "http://127.0.0.1:5000/api/auth"

OPENER = build_opener(ProxyHandler({}))

passed = 0

test_email = (
    f"auth-test-{uuid.uuid4().hex}@example.com"
)

test_password = secrets.token_hex(24)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def request(method, path, body=None, token=None):
    headers = {
        "Accept": "application/json"
    }

    data = None

    if body is not None:
        headers["Content-Type"] = "application/json"

        data = json.dumps(body).encode("utf-8")

    if token is not None:
        headers["Authorization"] = f"Bearer {token}"

    req = Request(
        BASE_URL + path,
        data=data,
        headers=headers,
        method=method
    )

    try:
        with OPENER.open(req, timeout=15) as response:
            return (
                response.status,
                json.loads(response.read())
            )

    except HTTPError as error:
        return (
            error.code,
            json.loads(error.read())
        )


def check(label, response, expected_status,
          expected_error=None):

    global passed

    status, body = response

    require(
        status == expected_status,
        f"{label}: expected HTTP "
        f"{expected_status}, received {status}"
    )

    require(
        body.get("success") == (status < 400),
        f"{label}: incorrect success indicator"
    )

    require(
        bool(body.get("requestId")),
        f"{label}: missing request identifier"
    )

    if expected_error is not None:
        require(
            body.get("error", {}).get("code")
            == expected_error,
            f"{label}: unexpected error code"
        )

    passed += 1

    print(f"PASS {passed:02d}: {label}")

    return body


def verify_user(user, expected_role):
    require(
        user.get("role_code") == expected_role,
        "Unexpected account role"
    )

    require(
        user.get("active") is True,
        "Account is not active"
    )

    require(
        isinstance(user.get("user_id"), str),
        "User identity must be a string"
    )

    allowed_fields = {
        "user_id",
        "email",
        "role_code",
        "active",
        "created_at"
    }

    require(
        set(user.keys()) == allowed_fields,
        "Unexpected or missing user response fields"
    )


def main():
    global passed

    print("=" * 55)
    print("AUTHENTICATION INTEGRATION VERIFICATION")
    print("=" * 55)

    print("Target: local backend only")
    print("Passwords and tokens will not be displayed.")
    print("One temporary citizen account will be created.")

    admin_email = input(
        "Administrator email: "
    ).strip()

    with warnings.catch_warnings():
        warnings.simplefilter(
            "error", getpass.GetPassWarning
        )

        admin_password = getpass.getpass(
            "Administrator password: "
        )

    # 1. Administrator login

    admin_login = check(
        "Administrator login",
        request(
            "POST",
            "/login",
            {
                "email": admin_email,
                "password": admin_password
            }
        ),
        200
    )

    admin_data = admin_login["data"]

    verify_user(
        admin_data["user"],
        "admin"
    )

    admin_token = admin_data["access_token"]

    require(
        admin_data["token_type"] == "Bearer",
        "Unexpected token type"
    )

    del admin_password

    # 2. Administrator profile

    admin_profile = check(
        "Authenticated administrator profile",
        request(
            "GET",
            "/me",
            token=admin_token
        ),
        200
    )

    verify_user(
        admin_profile["data"]["user"],
        "admin"
    )

    require(
        admin_profile["data"]["user"]["user_id"]
        == admin_data["user"]["user_id"],
        "Administrator identity mismatch"
    )

    # 3. Citizen registration

    print("\nTemporary test account:", test_email)

    registration = check(
        "Citizen registration",
        request(
            "POST",
            "/register",
            {
                "email": test_email,
                "password": test_password
            }
        ),
        201
    )

    citizen_user = registration["data"]["user"]

    verify_user(
        citizen_user,
        "citizen"
    )

    citizen_id = citizen_user["user_id"]

    print("Temporary citizen ID:", citizen_id)

    # 4. Duplicate registration

    check(
        "Duplicate registration rejected",
        request(
            "POST",
            "/register",
            {
                "email": test_email,
                "password": test_password
            }
        ),
        409,
        "REGISTRATION_CONFLICT"
    )

    # 5. Correct citizen login

    citizen_login = check(
        "Citizen login",
        request(
            "POST",
            "/login",
            {
                "email": test_email.upper(),
                "password": test_password
            }
        ),
        200
    )

    citizen_data = citizen_login["data"]

    verify_user(
        citizen_data["user"],
        "citizen"
    )

    require(
        citizen_data["user"]["user_id"]
        == citizen_id,
        "Citizen identity mismatch"
    )

    citizen_token = citizen_data["access_token"]

    # 6. Citizen profile

    citizen_profile = check(
        "Authenticated citizen profile",
        request(
            "GET",
            "/me",
            token=citizen_token
        ),
        200
    )

    verify_user(
        citizen_profile["data"]["user"],
        "citizen"
    )

    require(
        citizen_profile["data"]["user"]["user_id"]
        == citizen_id,
        "Citizen profile identity mismatch"
    )

    # 7. Incorrect password

    check(
        "Incorrect password rejected",
        request(
            "POST",
            "/login",
            {
                "email": test_email,
                "password": secrets.token_hex(24)
            }
        ),
        401,
        "INVALID_CREDENTIALS"
    )

    # 8. Role escalation rejected

    check(
        "Administrator self-registration rejected",
        request(
            "POST",
            "/register",
            {
                "email": test_email,
                "password": test_password,
                "role_code": "admin"
            }
        ),
        400,
        "UNEXPECTED_FIELDS"
    )

    # 9. Tampered token rejected

    parts = citizen_token.split(".")

    replacement = (
        "A" if parts[2][0] != "A" else "B"
    )

    parts[2] = replacement + parts[2][1:]

    tampered_token = ".".join(parts)

    check(
        "Tampered token rejected",
        request(
            "GET",
            "/me",
            token=tampered_token
        ),
        401,
        "INVALID_TOKEN"
    )

    # 10. Missing token rejected

    check(
        "Missing token rejected",
        request(
            "GET",
            "/me"
        ),
        401,
        "AUTHENTICATION_REQUIRED"
    )

    passed += 1
    print(
        f"PASS {passed:02d}: "
        "User responses contain only approved fields"
    )

    print("\n" + "=" * 55)
    print("FUNCTIONAL AUTHENTICATION TESTS PASSED")
    print("Checks passed:", passed)
    print("Temporary citizen ID:", citizen_id)
    print("Temporary citizen email:", test_email)
    print("Administrator account unchanged.")
    print("Temporary account retained for next tests.")
    print("=" * 55)


if __name__ == "__main__":
    try:
        main()

    except KeyboardInterrupt:
        print("\nTesting cancelled.")
        print("Temporary test email:", test_email)
        sys.exit(130)

    except Exception as error:
        print("\nFAIL:", type(error).__name__)

        if isinstance(error, RuntimeError):
            print(str(error))

        print("Checks passed:", passed)
        print("Temporary test email:", test_email)
        print("No automatic account deletion attempted.")
        sys.exit(1)
