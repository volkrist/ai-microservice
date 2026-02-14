$ErrorActionPreference = "Stop"

$api = "http://127.0.0.1:8001/v1/vacancies/manual"

$vacancies = @(
  @{
    source   = "manual"
    url      = "https://example.com/junior-python-backend"
    title    = "Junior Python Backend Developer"
    company  = "TestSoft"
    location = "Remote"
    text = @"
We are looking for a Junior Python Backend Developer to join our small engineering team.

Responsibilities:
- Develop and maintain backend services using Python.
- Work with FastAPI to build simple REST APIs.
- Write basic SQL queries and work with relational databases.
- Fix bugs and improve existing code.
- Participate in code reviews and team discussions.

Requirements:
- Basic knowledge of Python.
- Familiarity with FastAPI or Flask.
- Understanding of SQL and databases.
- Git basics (clone, commit, push).
- 0-1 year of commercial or educational experience.

Nice to have:
- Experience with async Python.
- Basic understanding of Docker.
- Interest in backend development and learning new technologies.

We offer:
- Fully remote work.
- Mentorship from senior developers.
- Flexible working hours.
- Opportunity to grow into a Middle developer role.
"@
  },

  @{
    source   = "manual"
    url      = "https://example.com/middle-python-backend"
    title    = "Python Backend Developer (Middle)"
    company  = "DataFlow"
    location = "Hybrid / Remote"
    text = @"
We are looking for a Python Backend Developer (Middle level) to work on scalable backend systems.

Responsibilities:
- Design and develop REST APIs using FastAPI.
- Integrate external services and APIs.
- Optimize database queries and improve performance.
- Write clean, maintainable, and testable code.
- Participate in architecture discussions.

Requirements:
- 2-4 years of experience with Python.
- Solid experience with FastAPI or Django.
- Good knowledge of SQL and relational databases.
- Experience with Git and basic CI/CD pipelines.
- Understanding of async programming in Python.

Nice to have:
- Experience with Docker and Docker Compose.
- Basic knowledge of cloud platforms (AWS, GCP, or Azure).
- Experience with background tasks (Celery, RQ).

We offer:
- Competitive salary.
- Flexible schedule.
- Professional growth and learning budget.
"@
  },

  @{
    source   = "manual"
    url      = "https://example.com/senior-python-backend"
    title    = "Senior Python Backend Engineer"
    company  = "CloudScale"
    location = "Remote"
    text = @"
We are hiring a Senior Python Backend Engineer to lead backend development for a high-load platform.

Responsibilities:
- Design system architecture and make technical decisions.
- Develop and maintain high-performance backend services in Python.
- Lead code reviews and mentor junior and middle developers.
- Work with distributed systems and microservices.
- Ensure scalability, reliability, and security of backend services.

Requirements:
- 5+ years of professional experience with Python.
- Strong experience with FastAPI, Django, or similar frameworks.
- Deep knowledge of SQL and NoSQL databases.
- Experience with cloud infrastructure (AWS preferred).
- Understanding of system design, scalability, and performance optimization.
- Experience leading technical initiatives or teams.

Nice to have:
- Experience with Kubernetes.
- Event-driven architectures.
- Monitoring and observability tools.

We offer:
- Senior-level compensation.
- Fully remote work.
- High level of technical ownership.
"@
  },

  @{
    source   = "manual"
    url      = "https://example.com/bad-python-vacancy"
    title    = "Python Developer"
    company  = "Unknown Startup"
    location = "Remote"
    text = @"
We are looking for a Python Developer.

Requirements:
- Python
- FastAPI
- Django
- Flask
- SQL
- NoSQL
- Docker
- Kubernetes
- AWS
- React
- Vue
- 1+ year experience, senior level preferred

We offer:
- Dynamic environment
- Competitive salary
"@
  }
)

foreach ($v in $vacancies) {
  try {
    $json = $v | ConvertTo-Json -Depth 10
    # диагностический вывод (1 раз)
    Write-Host $json
    $res = Invoke-RestMethod -Uri $api -Method POST -Body $json -ContentType "application/json"
    Write-Host "Created vacancy id:" $res.id "-" $v.title
  } catch {
    Write-Host "FAILED:" $v.title
    Write-Host ("STATUS: " + $_.Exception.Response.StatusCode.value__)
    $r = $_.Exception.Response.GetResponseStream()
    $sr = New-Object System.IO.StreamReader($r)
    Write-Host ("BODY: " + $sr.ReadToEnd())
    $sr.Close()
    throw
  }
}
