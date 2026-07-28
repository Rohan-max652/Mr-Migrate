import os
import time
import math
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

import boto3
import requests
from botocore.exceptions import ClientError
from boto3.s3.transfer import TransferConfig

from flask import Flask, jsonify, render_template, request, redirect, url_for, flash
from flask_login import (
    LoginManager,
    UserMixin,
    login_user,
    logout_user,
    login_required,
    current_user,
)
from sqlalchemy import (
    create_engine,
    Column,
    Integer,
    String,
    DateTime,
    ForeignKey,
    BigInteger,
    Text,
)
from sqlalchemy.orm import declarative_base, sessionmaker, relationship
from sqlalchemy.exc import IntegrityError
from werkzeug.security import generate_password_hash, check_password_hash

import os
from sqlalchemy import create_engine, text

def normalize_database_url(url: str) -> str:
    """
    Render gives DATABASE_URL like: postgres://user:pass@host:5432/db
    SQLAlchemy + psycopg expects: postgresql+psycopg://user:pass@host:5432/db
    """
    if not url:
        raise RuntimeError("DATABASE_URL is missing. Set it in Render Environment Variables.")
    if url.startswith("postgres://"):
        url = url.replace("postgres://", "postgresql+psycopg://", 1)
    # If already postgresql://, upgrade driver to psycopg
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    return url

DATABASE_URL = normalize_database_url(os.environ.get("DATABASE_URL", ""))

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    future=True,
)

def init_db():
    """
    Creates tables if they don't exist.
    Uses a Postgres advisory lock so it won't race if Render restarts.
    """
    ddl = [
        # USERS
        """
        CREATE TABLE IF NOT EXISTS users (
            id BIGSERIAL PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            full_name TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_login_at TIMESTAMPTZ
        );
        """,

        # MIGRATION HISTORY (your main feature)
        """
        CREATE TABLE IF NOT EXISTS migration_jobs (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            job_type TEXT NOT NULL, -- 'MIGRATE_BLOB_TO_S3', 'CREATE_BUCKET', 'CREATE_FOLDER'
            source_account TEXT,
            source_container TEXT,
            source_blob TEXT,
            dest_bucket TEXT,
            dest_prefix TEXT,

            status TEXT NOT NULL DEFAULT 'QUEUED', -- QUEUED/RUNNING/SUCCESS/FAILED
            bytes_total BIGINT NOT NULL DEFAULT 0,
            bytes_transferred BIGINT NOT NULL DEFAULT 0,

            started_at TIMESTAMPTZ,
            finished_at TIMESTAMPTZ,
            error_message TEXT,

            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """,

        # Useful indexes for dashboard/analytics
        """
        CREATE INDEX IF NOT EXISTS idx_migration_jobs_user_created
        ON migration_jobs(user_id, created_at DESC);
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_migration_jobs_status
        ON migration_jobs(status);
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_migration_jobs_created
        ON migration_jobs(created_at DESC);
        """,
    ]

    with engine.begin() as conn:
        # Advisory lock (any random number is fine, keep constant)
        conn.execute(text("SELECT pg_advisory_lock(987654321);"))
        try:
            for q in ddl:
                conn.execute(text(q))
        finally:
            conn.execute(text("SELECT pg_advisory_unlock(987654321);"))

# Run once when app starts
init_db()


# --------------------- App Config ---------------------
app = Flask(__name__, static_folder="static", template_folder="templates")

# Secret key for sessions (set in Render env vars)
app.config["SECRET_KEY"] = os.getenv("SECRET_KEY", "dev-secret-change-me")

# Database URL (Render Postgres provides DATABASE_URL automatically)
DATABASE_URL = os.getenv("DATABASE_URL")
if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL env var is missing")

# Render often provides postgres:// or postgresql://
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql+psycopg://", 1)
elif DATABASE_URL.startswith("postgresql://"):
    DATABASE_URL = DATABASE_URL.replace("postgresql://", "postgresql+psycopg://", 1)

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    future=True,
)

SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
Base = declarative_base()

# --------------------- Auth Setup ---------------------
login_manager = LoginManager()
login_manager.init_app(app)
login_manager.login_view = "login"


# --------------------- Models ---------------------
class User(Base, UserMixin):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    email = Column(String(255), unique=True, nullable=False, index=True)
    password_hash = Column(String(255), nullable=False)

    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    last_login_at = Column(DateTime(timezone=True), nullable=True)

    migrations = relationship("Migration", back_populates="user", cascade="all, delete-orphan")

    def set_password(self, pw: str):
        self.password_hash = generate_password_hash(pw)

    def check_password(self, pw: str) -> bool:
        return check_password_hash(self.password_hash, pw)


class Migration(Base):
    __tablename__ = "migrations"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)

    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), index=True)
    completed_at = Column(DateTime(timezone=True), nullable=True)

    status = Column(String(30), nullable=False, default="started")  # started/success/failed
    bytes_transferred = Column(BigInteger, nullable=False, default=0)

    source_url_sanitized = Column(Text, nullable=True)  # no SAS query string
    dest_bucket = Column(String(255), nullable=True)
    dest_key = Column(Text, nullable=True)

    message = Column(Text, nullable=True)

    user = relationship("User", back_populates="migrations")


Base.metadata.create_all(engine)


@login_manager.user_loader
def load_user(user_id):
    with SessionLocal() as db:
        return db.get(User, int(user_id))


# --------------------- Helpers ---------------------
def json_error(message: str, status: int = 400):
    return jsonify({"error": message}), status


def mb(nbytes: int) -> float:
    return float(nbytes) / (1024 * 1024)


def gb(nbytes: int) -> float:
    return float(nbytes) / (1024 * 1024 * 1024)


def validate_https_url(url: str) -> bool:
    try:
        p = urlparse(url)
        return p.scheme == "https" and bool(p.netloc)
    except Exception:
        return False


def sanitize_azure_url(full_url: str) -> str:
    """
    Remove SAS query params for safety (never store secrets).
    """
    try:
        parsed = urlparse(full_url)
        return f"{parsed.scheme}://{parsed.netloc}{parsed.path}"
    except Exception:
        return full_url[:500]


def build_s3_client(aws_access_key_id: str, aws_secret_access_key: str, aws_region: str):
    if not aws_access_key_id or not aws_secret_access_key or not aws_region:
        return None, "AWS Access Key ID, Secret Access Key, and Region are required."

    try:
        s3 = boto3.client(
            "s3",
            aws_access_key_id=aws_access_key_id.strip(),
            aws_secret_access_key=aws_secret_access_key.strip(),
            region_name=aws_region.strip(),
        )
        return s3, None
    except Exception as e:
        return None, f"Failed to initialize AWS client: {str(e)}"


def safe_bucket_create(s3, bucket_name: str, region: str):
    region = (region or "").strip()
    try:
        if region == "us-east-1":
            s3.create_bucket(Bucket=bucket_name)
        else:
            s3.create_bucket(
                Bucket=bucket_name,
                CreateBucketConfiguration={"LocationConstraint": region},
            )
        return None
    except ClientError as e:
        code = e.response.get("Error", {}).get("Code", "")
        msg = e.response.get("Error", {}).get("Message", str(e))

        if code == "BucketAlreadyOwnedByYou":
            return "Bucket already exists and is owned by you."
        if code == "BucketAlreadyExists":
            return "Bucket name already exists globally. Choose a different name."
        return f"{code}: {msg}"
    except Exception as e:
        return str(e)


# --------------------- Pages ---------------------
@app.get("/")
def landing():
    if current_user.is_authenticated:
        return redirect(url_for("dashboard"))
    return render_template("landing.html")


@app.route("/signup", methods=["GET", "POST"])
def signup():
    if current_user.is_authenticated:
        return redirect(url_for("dashboard"))

    if request.method == "POST":
        email = (request.form.get("email") or "").strip().lower()
        password = request.form.get("password") or ""

        if not email or "@" not in email:
            flash("Please enter a valid email.", "error")
            return redirect(url_for("signup"))
        if len(password) < 8:
            flash("Password must be at least 8 characters.", "error")
            return redirect(url_for("signup"))

        with SessionLocal() as db:
            user = User(email=email)
            user.set_password(password)
            db.add(user)
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                flash("Email already exists. Please login.", "error")
                return redirect(url_for("login"))

            login_user(user)
            user.last_login_at = datetime.now(timezone.utc)
            db.add(user)
            db.commit()
            return redirect(url_for("dashboard"))

    return render_template("signup.html")


@app.route("/login", methods=["GET", "POST"])
def login():
    if current_user.is_authenticated:
        return redirect(url_for("dashboard"))

    if request.method == "POST":
        email = (request.form.get("email") or "").strip().lower()
        password = request.form.get("password") or ""

        with SessionLocal() as db:
            user = db.query(User).filter(User.email == email).first()
            if not user or not user.check_password(password):
                flash("Invalid credentials.", "error")
                return redirect(url_for("login"))

            login_user(user)
            user.last_login_at = datetime.now(timezone.utc)
            db.add(user)
            db.commit()
            return redirect(url_for("dashboard"))

    return render_template("login.html")


@app.get("/logout")
@login_required
def logout():
    logout_user()
    return redirect(url_for("landing"))


@app.get("/dashboard")
@login_required
def dashboard():
    return render_template("dashboard.html")


@app.get("/migrate")
@login_required
def migrate_page():
    return render_template("migrate.html")


@app.get("/account")
@login_required
def account():
    with SessionLocal() as db:
        user = db.get(User, current_user.id)

        total_bytes = (
            db.query(Migration)
            .filter(Migration.user_id == current_user.id, Migration.status == "success")
            .with_entities(Migration.bytes_transferred)
            .all()
        )
        total_bytes = sum([x[0] for x in total_bytes]) if total_bytes else 0

        return render_template(
            "account.html",
            user=user,
            total_gb=round(gb(total_bytes), 3),
        )


# --------------------- Dashboard APIs ---------------------
@app.get("/api/analytics/summary")
@login_required
def api_analytics_summary():
    now = datetime.now(timezone.utc)
    start_24h = now - timedelta(days=1)
    start_30d = now - timedelta(days=30)
    start_365d = now - timedelta(days=365)

    with SessionLocal() as db:
        q = db.query(Migration).filter(Migration.user_id == current_user.id, Migration.status == "success")

        rows = q.all()

    b_24h = 0
    b_30d = 0
    b_365d = 0
    total = 0

    for r in rows:
        total += r.bytes_transferred or 0
        if r.completed_at and r.completed_at >= start_24h:
            b_24h += r.bytes_transferred or 0
        if r.completed_at and r.completed_at >= start_30d:
            b_30d += r.bytes_transferred or 0
        if r.completed_at and r.completed_at >= start_365d:
            b_365d += r.bytes_transferred or 0

    return jsonify(
        {
            "migrated_gb_24h": round(gb(b_24h), 3),
            "migrated_gb_30d": round(gb(b_30d), 3),
            "migrated_gb_365d": round(gb(b_365d), 3),
            "migrated_gb_total": round(gb(total), 3),
        }
    )


@app.get("/api/analytics/timeseries")
@login_required
def api_analytics_timeseries():
    """
    Returns last N days series for charting.
    """
    days = int(request.args.get("days", "30"))
    days = max(7, min(days, 365))

    now = datetime.now(timezone.utc)
    start = now - timedelta(days=days)

    with SessionLocal() as db:
        rows = (
            db.query(Migration)
            .filter(
                Migration.user_id == current_user.id,
                Migration.status == "success",
                Migration.completed_at != None,  # noqa: E711
                Migration.completed_at >= start,
            )
            .all()
        )

    # aggregate in python for portability
    buckets = {}
    for i in range(days + 1):
        d = (start.date() + timedelta(days=i)).isoformat()
        buckets[d] = 0

    for r in rows:
        d = r.completed_at.date().isoformat()
        if d in buckets:
            buckets[d] += r.bytes_transferred or 0

    labels = list(buckets.keys())
    values_gb = [round(gb(buckets[d]), 4) for d in labels]

    return jsonify({"labels": labels, "values_gb": values_gb})


@app.get("/api/history")
@login_required
def api_history():
    limit = int(request.args.get("limit", "30"))
    limit = max(10, min(limit, 200))

    with SessionLocal() as db:
        rows = (
            db.query(Migration)
            .filter(Migration.user_id == current_user.id)
            .order_by(Migration.created_at.desc())
            .limit(limit)
            .all()
        )

    items = []
    for r in rows:
        items.append(
            {
                "id": r.id,
                "created_at": r.created_at.isoformat() if r.created_at else None,
                "completed_at": r.completed_at.isoformat() if r.completed_at else None,
                "status": r.status,
                "gb": round(gb(r.bytes_transferred or 0), 4),
                "source": r.source_url_sanitized,
                "bucket": r.dest_bucket,
                "key": r.dest_key,
                "message": (r.message or "")[:400],
            }
        )

    return jsonify({"items": items})


# --------------------- Migration APIs (Protected) ---------------------
@app.post("/api/list-buckets")
@login_required
def api_list_buckets():
    payload = request.get_json(silent=True) or {}
    s3, e = build_s3_client(payload.get("awsAccessKeyId", ""), payload.get("awsSecretAccessKey", ""), payload.get("awsRegion", ""))
    if e:
        return json_error(e, 400)

    try:
        resp = s3.list_buckets()
        buckets = [{"name": b["Name"]} for b in resp.get("Buckets", [])]
        buckets.sort(key=lambda x: x["name"].lower())
        return jsonify({"buckets": buckets})
    except ClientError as ce:
        return json_error(f"AWS error: {ce}", 400)
    except Exception as ex:
        return json_error(f"Failed to list buckets: {str(ex)}", 500)


@app.post("/api/create-bucket")
@login_required
def api_create_bucket():
    payload = request.get_json(silent=True) or {}
    bucket_name = (payload.get("bucketName") or "").strip()
    if not bucket_name:
        return json_error("Bucket name is required.", 400)

    s3, e = build_s3_client(payload.get("awsAccessKeyId", ""), payload.get("awsSecretAccessKey", ""), payload.get("awsRegion", ""))
    if e:
        return json_error(e, 400)

    msg = safe_bucket_create(s3, bucket_name, payload.get("awsRegion", ""))
    if msg:
        return json_error(f"Failed to create bucket: {msg}", 400)

    return jsonify({"message": f"Bucket created: {bucket_name}"})


@app.post("/api/list-objects")
@login_required
def api_list_objects():
    payload = request.get_json(silent=True) or {}
    bucket_name = (payload.get("bucketName") or "").strip()
    prefix = payload.get("prefix") or ""

    if not bucket_name:
        return json_error("bucketName is required.", 400)

    s3, e = build_s3_client(payload.get("awsAccessKeyId", ""), payload.get("awsSecretAccessKey", ""), payload.get("awsRegion", ""))
    if e:
        return json_error(e, 400)

    prefix = prefix.lstrip("/")
    if prefix and not prefix.endswith("/"):
        prefix += "/"

    try:
        paginator = s3.get_paginator("list_objects_v2")
        page_iter = paginator.paginate(Bucket=bucket_name, Prefix=prefix, Delimiter="/")

        folders, files = [], []
        for page in page_iter:
            for cp in page.get("CommonPrefixes", []):
                pfx = cp.get("Prefix", "")
                rel = pfx[len(prefix):].rstrip("/") if pfx.startswith(prefix) else pfx.rstrip("/")
                if rel:
                    folders.append({"name": rel, "prefix": pfx})

            for obj in page.get("Contents", []):
                key = obj.get("Key", "")
                size = int(obj.get("Size", 0))
                if key.endswith("/") and size == 0:
                    continue
                if key == prefix:
                    continue

                rel = key[len(prefix):] if key.startswith(prefix) else key
                if not rel or "/" in rel:
                    continue
                files.append({"key": key, "name": rel, "size": size})

        folders.sort(key=lambda x: x["name"].lower())
        files.sort(key=lambda x: x["name"].lower())

        return jsonify({"folders": folders, "files": files, "prefix": prefix})
    except ClientError as ce:
        return json_error(f"AWS error: {ce}", 400)
    except Exception as ex:
        return json_error(f"Failed to list objects: {str(ex)}", 500)


@app.post("/api/create-folder")
@login_required
def api_create_folder():
    payload = request.get_json(silent=True) or {}
    bucket_name = (payload.get("bucketName") or "").strip()
    folder_name = (payload.get("folderName") or "").strip()
    prefix = payload.get("prefix") or ""

    if not bucket_name:
        return json_error("bucketName is required.", 400)
    if not folder_name:
        return json_error("folderName is required.", 400)

    s3, e = build_s3_client(payload.get("awsAccessKeyId", ""), payload.get("awsSecretAccessKey", ""), payload.get("awsRegion", ""))
    if e:
        return json_error(e, 400)

    prefix = prefix.lstrip("/")
    if prefix and not prefix.endswith("/"):
        prefix += "/"

    folder_clean = folder_name.strip("/").strip()
    if not folder_clean:
        return json_error("Invalid folder name.", 400)

    key = f"{prefix}{folder_clean}/"

    try:
        s3.put_object(Bucket=bucket_name, Key=key, Body=b"")
        return jsonify({"message": f"Folder created: {folder_clean}"})
    except ClientError as ce:
        return json_error(f"AWS error: {ce}", 400)
    except Exception as ex:
        return json_error(f"Failed to create folder: {str(ex)}", 500)


@app.post("/api/transfer")
@login_required
def api_transfer():
    payload = request.get_json(silent=True) or {}

    blob_sas_url = (payload.get("blobSasUrl") or "").strip()
    bucket_name = (payload.get("bucketName") or "").strip()
    s3_key = (payload.get("s3Key") or "").strip()

    if not blob_sas_url:
        return json_error("blobSasUrl is required.", 400)
    if not validate_https_url(blob_sas_url):
        return json_error("Invalid SAS URL. Must be a valid HTTPS URL.", 400)
    if not bucket_name:
        return json_error("bucketName is required.", 400)
    if not s3_key:
        return json_error("s3Key is required.", 400)

    aws_access_key_id = payload.get("awsAccessKeyId", "")
    aws_secret_access_key = payload.get("awsSecretAccessKey", "")
    aws_region = payload.get("awsRegion", "")

    s3, e = build_s3_client(aws_access_key_id, aws_secret_access_key, aws_region)
    if e:
        return json_error(e, 400)

    sanitized_source = sanitize_azure_url(blob_sas_url)

    # Create migration row first
    mig_id = None
    started = datetime.now(timezone.utc)
    t0 = time.time()

    with SessionLocal() as db:
        mig = Migration(
            user_id=current_user.id,
            status="started",
            bytes_transferred=0,
            source_url_sanitized=sanitized_source,
            dest_bucket=bucket_name,
            dest_key=s3_key,
            message="Transfer started",
            created_at=started,
        )
        db.add(mig)
        db.commit()
        mig_id = mig.id

    try:
        # Stream from Azure
        head = requests.head(blob_sas_url, timeout=30, allow_redirects=True)
        content_length = int(head.headers.get("Content-Length", "0")) if head.ok else 0

        resp = requests.get(blob_sas_url, stream=True, timeout=60)
        resp.raise_for_status()

        cfg = TransferConfig(
            multipart_threshold=8 * 1024 * 1024,
            multipart_chunksize=8 * 1024 * 1024,
            max_concurrency=4,
            use_threads=True,
        )

        s3.upload_fileobj(resp.raw, bucket_name, s3_key, Config=cfg)

        t1 = time.time()
        completed = datetime.now(timezone.utc)

        with SessionLocal() as db:
            mig = db.get(Migration, mig_id)
            mig.status = "success"
            mig.completed_at = completed
            mig.bytes_transferred = content_length if content_length > 0 else 0
            mig.message = f"Transfer completed in {round(t1 - t0, 2)}s"
            db.add(mig)
            db.commit()

        return jsonify({"message": f"File successfully transferred to s3://{bucket_name}/{s3_key}"})

    except requests.RequestException as re:
        with SessionLocal() as db:
            mig = db.get(Migration, mig_id)
            mig.status = "failed"
            mig.completed_at = datetime.now(timezone.utc)
            mig.message = f"Azure download failed: {str(re)}"
            db.add(mig)
            db.commit()
        return json_error(f"Azure download failed: {str(re)}", 400)

    except ClientError as ce:
        with SessionLocal() as db:
            mig = db.get(Migration, mig_id)
            mig.status = "failed"
            mig.completed_at = datetime.now(timezone.utc)
            mig.message = f"AWS upload failed: {str(ce)}"
            db.add(mig)
            db.commit()
        return json_error(f"AWS upload failed: {str(ce)}", 400)

    except Exception as ex:
        with SessionLocal() as db:
            mig = db.get(Migration, mig_id)
            mig.status = "failed"
            mig.completed_at = datetime.now(timezone.utc)
            mig.message = f"Transfer failed: {str(ex)}"
            db.add(mig)
            db.commit()
        return json_error(f"Transfer failed: {str(ex)}", 500)


# --------------------- Run (Local) ---------------------
if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=True)
