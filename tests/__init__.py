
import os

# Tests start from an empty config folder, which is how a new copy looks. The
# ones about signing in set up their own.
os.environ.setdefault("EBOOK_LIB_NO_PASSWORD", "1")
