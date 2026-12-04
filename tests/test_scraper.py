"""Unit tests for the scraper's parsing helpers (offline)."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scraper"))
from scrape import d, clean_name

def test_date_parser_basic():
    assert d("6 November 1986") == "1986-11-06"

def test_date_parser_strips_references():
    assert d("1 June 2013[1]") == "2013-06-01"

def test_clean_name_strips_markers():
    assert clean_name("Alex Ferguson‡") == "Alex Ferguson"
    assert clean_name("Arsène Wenger †") == "Arsène Wenger"
    assert clean_name("Plain Name") == "Plain Name"
