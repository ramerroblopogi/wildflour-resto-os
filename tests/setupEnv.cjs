require("dotenv").config();

process.env.NODE_ENV = "test";
process.env.DB_NAME = process.env.DB_TEST_NAME || "wildflour_restaurant_test";
process.env.DB_LOGGING = "false";
